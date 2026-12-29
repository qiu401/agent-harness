"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runAgentLoop = exports.capObservation = void 0;
const llm_1 = require("../llm");
const agent_1 = require("../agent");
const tools_1 = require("../tools");
const bench_answer_1 = require("../bench-answer");
const query_planner_1 = require("../tools/search/query-planner");
const deadline_1 = require("../deadline");
const bench_answer_2 = require("../bench-answer");
const answer_contract_1 = require("../answer-contract");
const query_plan_utils_1 = require("../tools/search/query-plan-utils");
/** 截断工具观察后再塞进上下文，防止长网页把 token 撑爆 */
function capObservation(text, maxLength) {
    const limit = maxLength || 6000;
    if (text.length <= limit)
        return text;
    const tail = Math.floor(limit * 0.25);
    return text.slice(0, limit - tail) + "\n...(工具观察中段已截断，原文共 " + text.length + " 字符)...\n" + text.slice(-tail);
}
exports.capObservation = capObservation;
/**
 * 把会话历史整理成发给大模型的 messages
 * tool 角色的消息在多数 OpenAI 兼容服务里需要 tool_call_id，
 * 这里统一转成 user 文本，兼容性最好。
 */
function buildMessages(session, systemPrompt, attachments) {
    const history = session.getMessages();
    const messages = [{ role: "system", content: systemPrompt }];
    const firstUserIndex = history.findIndex((m) => m.role === "user" && !m.content.startsWith("[上一轮问题摘要]"));
    history.forEach((m, index) => {
        if (m.role === "system")
            return;
        const message = { role: m.role === "tool" && !m.toolCallId ? "user" : m.role, content: m.content };
        if (m.toolCallId)
            message.tool_call_id = m.toolCallId;
        if (m.toolCalls)
            message.tool_calls = m.toolCalls;
        // 思考模式（deepseek-reasoner 等）要求把 assistant 的 reasoning_content 原样回传，
        // 否则下一轮工具调用会直接返回 HTTP 400。
        if (m.role === "assistant" && m.reasoningContent)
            message.reasoning_content = m.reasoningContent;
        if (attachments && attachments.length > 0 && index === firstUserIndex) {
            message.content = [
                { type: "text", text: m.content },
                ...attachments.map((attachment) => ({
                    type: "image_url",
                    image_url: { url: attachment.dataUrl },
                })),
            ];
        }
        messages.push(message);
    });
    return messages;
}
/**
 * 重复提问隔离：同一会话里再次提出相同问题时，上一轮的答案与工具结果仍在上下文里，
 * 模型容易直接复述旧结论而不再检索。这里只比较规范化后的文字，不改写字面内容，
 * 因此不同问题不会被误判为重复。
 */
function normalizeQuestionForComparison(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[\u0000-\u0020\u3000，。！？、；：“”‘’（）《》〈〉【】\[\]{}()<>?.,;:'"!\-_/\\|~`*#+=]/g, "");
}
function isRepeatedQuestion(session, question) {
    const key = normalizeQuestionForComparison(question);
    if (key.length < 8)
        return false;
    return session
        .getMessages()
        .some((m) => m.role === "user" && normalizeQuestionForComparison(m.content) === key);
}
/** 清理模型直接给出的自然语言答案：去掉代码块包裹与常见前缀 */
function cleanNaturalAnswer(text) {
    let out = String(text || "").trim();
    out = out.replace(/^```[a-zA-Z]*\n?/, "").replace(/```\s*$/, "").trim();
    out = out.replace(/^(最终回答|最终答案|Answer|回答)[:：]\s*/i, "").trim();
    return out;
}
/** 判断一段文本是否像可以直接采纳的最终答案（而不是半截思考） */
function isUsableNaturalAnswer(text) {
    const value = text.trim();
    if (value.length < 30)
        return false;
    if (value.indexOf('"action"') !== -1)
        return false;
    if (value.indexOf('"thought"') !== -1)
        return false;
    return true;
}
/** 工具调用失败时的可读错误文本 */
function errorText(err) {
    return "工具执行失败：" + String((err && err.message) || err);
}
/** 延迟引用，避免 tools 与 agent-loop 之间的循环依赖在加载期出问题 */
function describeToolsForPrompt() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const tools = require("../tools");
    return tools.describeTools();
}
/** Bench 系统提示词：在通用提示词后只追加由题目类型推导出的通用检索策略，不包含任何题目答案。 */
function systemPromptFor(profile, userInput) {
    const base = (0, llm_1.buildSystemPrompt)(describeToolsForPrompt(), profile) + (profile === "bench" && process.env.BENCH_SELFTEST_LOCAL_MATERIAL === "1" ? "\n【本地材料测试】所有决定答案的事实均在题面中。不要调用联网工具，只使用题面与 calculator；严格保留名称、编号、分数、单位及指定格式。" : "");
    if ((profile !== "bench" && profile !== "chat-bench") || !userInput)
        return base;
    const hint = (0, bench_answer_1.buildQuestionStrategyHint)(userInput);
    return hint ? base + "\n\n## 本题通用策略提示\n" + hint : base;
}
/** 判断题目是否要求完整表格/名录/清单（这类题不能套用“只输出简短短语”的收尾要求）。 */
function isLongFormOutputTask(userInput) {
    const text = String(userInput || "");
    if (!text)
        return false;
    if (/(一整[个张]?|整张|单张|完整|全部|所有|逐条|逐一).{0,16}(表格|列表|名单|名录|清单|markdown|Markdown)/.test(text))
        return true;
    if (/(表格|列表|名单|名录|清单).{0,16}(整理|汇总|列出|输出|格式)/.test(text))
        return true;
    if (/(不得|不要|不能).{0,8}(省略|遗漏|拆分|漏掉)/.test(text))
        return true;
    if (/(分行排列|分行列出|按.{0,10}分行|逐省|分省|各省|各地区|各城市|历次|历年|所有年份|每个年份|每个地区)/.test(text))
        return true;
    const numberedItems = (text.match(/\d+\s*[）).、]/g) || []).length;
    if (numberedItems >= 3 && /(整理|统计|汇总|列出|收集|填写|输出).{0,16}(数据|信息|情况|表格|清单)/.test(text))
        return true;
    return false;
}
/**
 * 收到步数上限后的收尾：只允许模型输出最终答案，不允许再调工具。
 * 这是"跑到第 10 步还没结论"的兜底，避免直接报"执行中断"。
 */
async function finalizeAnswer(session, steps, onStep, profile, attachments, userInput, deadlineMs) {
    const startedAt = Date.now();
    const evidenceBrief = (profile === "bench" || profile === "chat-bench") ? (0, bench_answer_1.buildEvidenceBrief)(steps, userInput) : "";
    const longForm = isLongFormOutputTask(userInput);
    session.addMessage("user", "[收尾指令] 已达到时间/步数上限。请立即基于上面所有工具返回结果给出最终答案。" +
        (longForm
            ? "本题要求完整的表格/名录/清单：必须从第一项到最后一项逐条完整输出，不得跳过任何编号、不得只写到一半、不得用“其余略/等”代替；每行保持紧凑，保留题目明确要求的字段，不要调用任何工具。只输出最终答案本身，不要输出思考过程或额外解释。"
            : "按原题要求输出答案，保留字段、单位、换行及明确要求的格式；不要再调用任何工具，不要输出决策 JSON。") +
        "有证据支持且符合主要条件时给出最可信候选；核心信息缺失或无法唯一确定且没有可靠候选时，如实说明，不得编造。" +
        "若题目要求“播放量最高/排名第一/榜首/榜单第一”的具体条目，优先采用已有证据指向的条目；" +
        (longForm
            ? "只输出已经核实到的真实条目；严禁编造条目，也严禁用“以官网为准”等占位内容凑行数。"
            : "只有账号、频道整体主题、简介或认证时，也可据此给出最可能的领域/对象候选。") +
        (evidenceBrief
            ? "\n\n[证据分级摘要：以下为 A/B 级有效证据，C 级工具错误已剔除，优先据此作答]\n" + evidenceBrief
            : ""));
    try {
        let finalizeTimer = null;
        const finalizeTimeoutMs = Math.min(longForm ? 60000 : 30000, deadlineMs === undefined ? Infinity : Math.max(0, deadlineMs - Date.now()));
        if (finalizeTimeoutMs <= 0)
            throw new Error("finalize deadline");
        const raw = await Promise.race([
            (0, llm_1.chatCompletion)(buildMessages(session, systemPromptFor(profile, userInput), attachments).map((m) => m.role === "tool" ? { role: "user", content: "[工具观察] " + m.content } : m.tool_calls ? { role: "assistant", content: "[过去的工具调用] " + JSON.stringify(m.tool_calls) } : m), undefined, { jsonMode: false }),
            new Promise((resolve) => {
                finalizeTimer = setTimeout(() => resolve(""), finalizeTimeoutMs);
            }),
        ]).finally(() => {
            if (finalizeTimer)
                clearTimeout(finalizeTimer);
        });
        if (!raw)
            throw new Error("finalize timeout");
        const parsed = (0, agent_1.parseDecision)(raw);
        let answer = "";
        if (parsed.decision && parsed.decision.action === "final" && parsed.decision.answer) {
            answer = parsed.decision.answer;
        }
        else {
            answer = cleanNaturalAnswer(raw);
        }
        answer = (0, answer_contract_1.cleanSingleAmount)(userInput || "", answer.trim());
        if (answer) {
            const step = {
                index: steps.length,
                thought: "步数已满，进入收尾总结",
                action: "final",
                detail: answer.slice(0, 120),
                observation: answer,
                ok: true,
                durationMs: Date.now() - startedAt,
            };
            steps.push(step);
            session.addMessage("assistant", answer);
            if (onStep)
                onStep(step);
            return { ok: true, answer: answer, steps: steps };
        }
    }
    catch {
        // 收尾调用失败，落回下面的失败返回
    }
    return {
        ok: false,
        answer: "",
        steps: steps,
        reason: "已达到最大步数且收尾失败，请把问题问得更具体（例如直接指定榜单或年份）。",
    };
}
/**
 * ReAct 循环主体
 * 1. 把历史 + 系统提示词发给模型
 * 2. 解析决策：tool -> 执行工具并写回会话；final -> 结束
 * 3. 解析失败时：若模型给的是自然语言答案则直接采纳；否则要求纠正（不占用步数）
 * 4. 步数用尽后进入收尾，强制模型总结，而不是直接报错
 */
async function runAgentLoop(session, userInput, options) {
    var _a;
    const requestedSteps = options && options.maxSteps ? options.maxSteps : 30;
    const onStep = options ? options.onStep : undefined;
    const profile = options ? options.profile : undefined;
    const bounded = profile === "bench" || profile === "chat-bench";
    const maxSteps = bounded ? Math.min(requestedSteps, userInput.length > 160 || isLongFormOutputTask(userInput) ? 16 : 12) : requestedSteps;
    const attachments = options ? options.attachments : undefined;
    // 重复提问时清空上下文，避免模型直接复述上一轮旧答案、跳过检索。
    if (profile === "chat-bench") {
        const prior = session.getMessages();
        const previousQuestion = [...prior].reverse().find(m => m.role === "user" && !/^\[/.test(m.content));
        const previousAnswer = [...prior].reverse().find(m => m.role === "assistant" && m.content && !m.toolCalls);
        const followup = /^(?:继续|接着|上[一个]题|刚才|关于上一|再详细|它呢|那它|那他|那她|what about it|continue|follow up)/i.test(userInput.trim());
        session.reset();
        // Preserve a small text-only reference for explicit follow-ups, not previous tools/reasoning.
        if (followup && previousQuestion && previousAnswer) {
            session.addMessage("user", "[上一轮问题摘要] " + previousQuestion.content.slice(0, 800));
            session.addMessage("assistant", previousAnswer.content.slice(0, 1800));
        }
    }
    else if (isRepeatedQuestion(session, userInput))
        session.reset();
    session.addMessage("user", userInput);
    const steps = [];
    let usedSteps = 0;
    let formatRetries = 0;
    let guard = 0;
    let networkToolUsed = false;
    const loopStartedAt = Date.now();
    const localMaterial = process.env.BENCH_SELFTEST_LOCAL_MATERIAL === "1";
    const derived = bounded ? (0, answer_contract_1.deriveExactAnswer)(userInput) : null;
    const emitFinal = (raw, thought = "") => {
        const answer = (derived === null || derived === void 0 ? void 0 : derived.answer) || (0, answer_contract_1.cleanSingleAmount)(userInput, raw);
        const step = { index: steps.length, thought, action: "final", detail: answer.slice(0, 120), observation: answer, ok: true };
        steps.push(step);
        session.addMessage("assistant", answer);
        if (onStep)
            onStep(step);
        return { ok: true, answer, steps };
    };
    if (derived && (profile === "chat-bench" || localMaterial))
        return emitFinal(derived.answer, derived.method);
    if (derived)
        session.addMessage("user", "[题面确定性计算校验] " + derived.method + "，结果为 " + derived.answer + "。此结果仅从题面数字计算。");
    const benchDeadline = Math.min(loopStartedAt + 165000, (_a = options === null || options === void 0 ? void 0 : options.deadlineMs) !== null && _a !== void 0 ? _a : Infinity);
    const finalizeReserveMs = isLongFormOutputTask(userInput) ? 60000 : 30000;
    const newToolDeadline = benchDeadline - finalizeReserveMs;
    const remainingWork = () => Math.max(0, newToolDeadline - Date.now());
    let autoVerifyAttempted = false;
    let nativeDisabled = false;
    let lastCandidate = "";
    let invalidAnswerRetried = false;
    // Runner 单题硬上限约 180 秒。165 秒是总预算，其中长表格题最后 60 秒、普通题最后 30 秒不再发起新工具调用，
    // 留给证据整理与模型收尾；单个工具调用最多等 18 秒，避免慢抓取/OCR 吃光时间导致被外部杀掉。
    const benchToolWaitMs = 18000;
    const toolFailures = new Map();
    const priorCalls = new Map();
    let blockedRounds = 0;
    const canonicalUrl = (raw) => {
        try {
            const u = new URL(String(raw || ""));
            u.hash = "";
            for (const k of Array.from(u.searchParams.keys()))
                if (/^utm_|^spm$/i.test(k))
                    u.searchParams.delete(k);
            u.searchParams.sort();
            return u.toString();
        }
        catch {
            return String(raw || "");
        }
    };
    const callKey = (name, args = {}) => {
        const a = { ...args };
        if (name === "web_fetch") {
            a.url = canonicalUrl(a.url);
            if (/^(true|1|yes|是)$/i.test(String(a.all_pages))) {
                // offset/keyword/limit do not change all_pages semantics: never repeat a successful full crawl.
                return name + ":" + a.url + ":all_pages";
            }
        }
        if (name === "web_search")
            return name + ":" + normalizeSearchQuery(a.query);
        if (name === "image_search")
            return name + ":" + normalizeSearchQuery(a.keyword || a.query);
        return name + ":" + JSON.stringify(Object.keys(a).sort().map(k => [k, a[k]]));
    };
    const markCall = (name, args, ok) => {
        const key = callKey(name, args);
        const prev = priorCalls.get(key);
        priorCalls.set(key, { ok, attempts: ((prev === null || prev === void 0 ? void 0 : prev.attempts) || 0) + 1 });
    };
    const failureKey = (name, args) => name === "web_fetch" ? name + ":" + hostOf(args === null || args === void 0 ? void 0 : args.url) : name;
    let timeCutoffReached = false;
    let consecutiveSearches = 0;
    let totalSearches = 0;
    const MAX_BENCH_SEARCHES = 6;
    const seenZhihuTokens = new Set();
    const seenSearchQueries = new Set();
    const walledHosts = new Set();
    const deadHosts = new Set();
    const normalizeSearchQuery = (q) => String(q || "").toLowerCase().replace(/\s+/g, " ").trim();
    const hostOf = (u) => {
        try {
            return new URL(String(u || "")).hostname.toLowerCase();
        }
        catch {
            return "";
        }
    };
    const noteHardNetworkFailure = (name, args, failed, observation) => {
        if (name !== "web_fetch" || !failed)
            return;
        if (!/等待超时|工具执行.*超时|timeout|ETIMEDOUT/i.test(String(observation || "")))
            return;
        const h = hostOf(args && args.url);
        if (h)
            deadHosts.add(h);
    };
    const runToolBounded = async (tool, args) => {
        if (!bounded)
            return tool.run(args);
        // 已超时的站点后续换关键词/换路径也不再等满 18 秒；直接返回失败，让模型改查其他来源。
        if (tool.name === "web_fetch" && args && typeof args.url === "string") {
            const deadHost = hostOf(args.url);
            if (deadHost && deadHosts.has(deadHost)) {
                return { ok: false, content: "", error: "该站点此前抓取超时，本次调用未执行；请改用其他来源或基于已有证据作答，不要换关键词重试同一站点。" };
            }
        }
        // Full directory crawls require a larger per-call window, still bounded by the shared deadline.
        const allPages = tool.name === "web_fetch" && /^(true|1|yes|是)$/i.test(String(args.all_pages));
        try {
            const budget = Math.min(allPages ? 70000 : benchToolWaitMs, remainingWork());
            return await (0, deadline_1.within)(() => tool.run({ ...args, __deadlineMs: Date.now() + Math.max(0, budget - 1000) }), budget, "工具执行");
        }
        catch (err) {
            return { ok: false, content: "", error: errorText(err) };
        }
    };
    /** Bench 下控制新工具调用：时间不足 25 秒或同一工具连续失败 2 次时直接拦截。 */
    const toolBlockedReason = (name, args) => {
        if (!bounded)
            return "";
        if (Date.now() >= newToolDeadline) {
            timeCutoffReached = true;
            return "已进入收尾阶段（时间预算剩余不足 " + Math.round(finalizeReserveMs / 1000) + " 秒），本次工具调用未执行。请立刻基于已有证据给出最终候选答案。";
        }
        const previous = priorCalls.get(callKey(name, args || {}));
        if (previous && (previous.ok || previous.attempts >= 2))
            return "相同工具参数已执行；请复用先前结果或换不同来源。all_pages 返回整表，不支持用 offset 重复抓取。";
        if (localMaterial && name !== "calculator")
            return "本地材料测试：仅使用题面和计算工具，不进行外部检索。";
        if (bounded && name === "web_search" && totalSearches >= MAX_BENCH_SEARCHES) {
            return "本题 web_search 已达 " + MAX_BENCH_SEARCHES + " 次上限，本次搜索未执行。请立即停止搜索，只根据已有搜索结果直接给出最终答案；不要再换关键词。";
        }
        if (bounded && name === "web_search" && consecutiveSearches >= 3) {
            return "已连续搜索 3 次但没有抓取任何正文页面。本次搜索未执行；请立即用 web_fetch 打开搜索结果中最权威的 1 条具体文章/主页并核实，或基于现有证据直接作答，不要只反复搜索。";
        }
        if (bounded && name === "web_search" && args) {
            const q = normalizeSearchQuery(args.query);
            const plan = (0, query_planner_1.getActiveBenchSearchPlan)();
            if (q && plan && plan.excluded_entities.length > 0) {
                const hitExcluded = (0, query_plan_utils_1.findExcludedEntityInQuery)(q, plan.excluded_entities);
                if (hitExcluded) {
                    return ("“" + hitExcluded + "”是题面明确排除的对象，本次搜索未执行。不要检索被排除对象，也不要把它当作答案主体；" +
                        "请改用题目给出的检索规划词，先锁定真正的主体公司/机构。");
                }
            }
            if (q && seenSearchQueries.has(q)) {
                return "这个检索词已经查过，本次搜索未执行。请直接使用前面已有结果；若还不够，请换一个实质不同的关键词或抓取新来源，不要重复搜同一句。";
            }
        }
        if (bounded && name === "web_fetch" && args && typeof args.url === "string") {
            const url = args.url;
            if (/zhihu\.com\/search/i.test(url)) {
                return "不要直接抓取知乎站内搜索页（需要登录且会 403）。请改用 web_search 检索，或用 web_fetch 打开搜索结果里已有的具体文章/报道页面。";
            }
            const m = url.match(/zhihu\.com\/people\/([A-Za-z0-9_-]+)/i);
            if (m && !seenZhihuTokens.has(m[1])) {
                return "这个知乎主页链接（token=" + m[1] + "）没有出现在任何搜索结果里，疑似自行猜测/拼接的账号地址。禁止猜知乎主页 token；请立即用 web_fetch 打开搜索结果中已经出现的具体人物报道/文章链接（例如媒体专访）核实，或改用其他来源。";
            }
            const h = hostOf(url);
            if (h && walledHosts.has(h)) {
                return "这个站点此前的页面只返回登录/动态渲染外壳，没有拿到实际数据；本次抓取未执行。不要继续尝试该站点的其他日期或月份参数，请改用其他来源或基于已有证据作答。";
            }
        }
        if ((toolFailures.get(failureKey(name, args)) || 0) >= 2) {
            return "工具 " + name + " 已连续失败 2 次，本次调用未执行；请改用其他来源或立即给出最可信候选答案。";
        }
        return "";
    };
    const recordToolOutcome = (name, failed, args) => {
        if (!name)
            return;
        if (failed)
            toolFailures.set(failureKey(name, args), (toolFailures.get(failureKey(name, args)) || 0) + 1);
        else
            toolFailures.set(failureKey(name, args), 0);
    };
    /**
     * Bench 模式下如果模型想零工具直接作答，平台侧会因为没有可验证的外部 HTTPS 检索连接而判失败。
     * 这里不信任模型的“我记得答案”，自动补一次通用 web_search 再让它基于工具结果重新作答。
     */
    const autoVerifySearch = async () => {
        // 本地合成题的事实全部包含在题面材料中；自测时可显式跳过平台联网校验补搜，
        // 避免无关网页污染材料理解测试。该标记只由 scripts/selftest.js 注入子进程，
        // 不改变正常 bench / Runner 环境的默认联网校验行为。
        if (localMaterial)
            return false;
        if (profile !== "bench" || networkToolUsed || autoVerifyAttempted || usedSteps >= maxSteps)
            return false;
        autoVerifyAttempted = true;
        // 只剩不到 50 秒时不再补检索，直接收尾，避免把最后时间花在必须走网络的一步上。
        if (profile === "bench" && Date.now() - loopStartedAt > 50000)
            return false;
        const searchTool = (0, tools_1.getTool)("web_search");
        if (!searchTool)
            return false;
        const plan = (0, query_planner_1.getActiveBenchSearchPlan)();
        const candidates = (plan === null || plan === void 0 ? void 0 : plan.queries.length) ? plan.queries : [userInput.split("\n\n【")[0].replace(/\s+/g, " ").trim().slice(0, 160)];
        const query = candidates.find((q) => q && !toolBlockedReason("web_search", { query: q }));
        if (!query)
            return false;
        totalSearches++;
        consecutiveSearches++;
        seenSearchQueries.add(normalizeSearchQuery(query));
        const startedAt = Date.now();
        let observation = "";
        let ok = true;
        try {
            const result = await runToolBounded(searchTool, { query, limit: 10 });
            ok = result.ok;
            observation = result.ok ? result.content : result.error || result.content;
        }
        catch (err) {
            ok = false;
            observation = errorText(err);
        }
        const callId = "auto_verify_search_" + Date.now();
        session.addMessage("assistant", "", {
            toolCalls: [
                {
                    id: callId,
                    type: "function",
                    function: { name: "web_search", arguments: JSON.stringify({ query, limit: 10 }) },
                },
            ],
        });
        session.addMessage("tool", capObservation("web_search 的返回结果：\n" + observation, 12000), {
            toolCallId: callId,
            toolName: "web_search",
        });
        const step = {
            index: steps.length,
            thought: "自动补一次检索核实，避免零工具作答",
            action: "tool:web_search",
            detail: query,
            args: { query, limit: 10 },
            observation,
            ok,
            durationMs: Date.now() - startedAt,
        };
        steps.push(step);
        if (onStep)
            onStep(step);
        usedSteps++;
        recordToolOutcome("web_search", !ok);
        markCall("web_search", { query }, ok);
        if (ok && observation.trim()) {
            networkToolUsed = true;
            const tokens = observation.match(/zhihu\.com\/people\/[A-Za-z0-9_-]+/gi) || [];
            for (const t of tokens)
                seenZhihuTokens.add(t.split("/").pop());
        }
        return true;
    };
    while (usedSteps < maxSteps) {
        guard++;
        if (guard > maxSteps + 6)
            break;
        // Runner 单题总时限约 180 秒；留出最后一次收尾模型调用时间，避免被外部强制终止。
        if (bounded && Date.now() >= newToolDeadline)
            break;
        const stepStartedAt = Date.now();
        const nativeSystemPrompt = systemPromptFor(options ? options.profile : undefined, userInput);
        let native = { content: "", toolCalls: [] };
        if (!nativeDisabled) {
            try {
                const invoke = () => (0, llm_1.chatCompletionTool)(buildMessages(session, nativeSystemPrompt, attachments), (0, tools_1.openAiToolSchemas)());
                if (bounded) {
                    const attemptDeadline = Date.now() + Math.min(45000, remainingWork());
                    try {
                        native = await (0, deadline_1.within)(invoke, attemptDeadline - Date.now(), "模型工具调用");
                    }
                    catch (firstErr) {
                        // Prefer the native protocol on a transient connection failure; compatibility errors fall back immediately.
                        if (!/HTTP 5\d\d|ECONNRESET|ETIMEDOUT|socket|fetch failed/i.test(String((firstErr === null || firstErr === void 0 ? void 0 : firstErr.message) || firstErr)) || attemptDeadline - Date.now() < 1000)
                            throw firstErr;
                        native = await (0, deadline_1.within)(invoke, attemptDeadline - Date.now(), "模型工具调用重试");
                    }
                }
                else
                    native = await invoke();
            }
            catch (err) {
                const step = {
                    index: steps.length, thought: "", action: "llm_error", detail: "native tool calling",
                    observation: errorText(err), ok: false, durationMs: Date.now() - stepStartedAt,
                };
                steps.push(step);
                if (onStep)
                    onStep(step);
                // Switch to text ReAct only when native tool calling is unavailable; keep actual tool execution/auditing.
                nativeDisabled = true;
            }
        }
        if ((!native.toolCalls || native.toolCalls.length === 0) && native.content && native.content.trim()) {
            // 兼容部分模型把 tool call 以旧 ReAct JSON 文本形式返回（而不是原生 tool_calls）
            const textObj = (0, agent_1.extractFirstJsonObject)(native.content.trim());
            if (textObj && typeof textObj === "object") {
                if (textObj.action === "tool" && typeof textObj.tool === "string") {
                    native.toolCalls = [
                        {
                            id: "text_tool_" + Date.now(),
                            name: textObj.tool,
                            arguments: textObj.args && typeof textObj.args === "object" ? textObj.args : {},
                        },
                    ];
                    native.content = "";
                }
                else if (textObj.action === "final" && typeof textObj.answer === "string") {
                    native.content = textObj.answer;
                }
                else if (!/(?:输出|返回|使用|give|return|output|format).{0,15}JSON|JSON.{0,10}(格式|对象|数组)/i.test(userInput) && typeof textObj.query === "string" && textObj.query.trim()) {
                    // 模型退化成只发工具参数裸 JSON 时，直接补成 web_search 调用
                    native.toolCalls = [
                        {
                            id: "text_tool_" + Date.now(),
                            name: "web_search",
                            arguments: { ...textObj },
                        },
                    ];
                    native.content = "";
                }
                else if (!/(?:输出|返回|使用|give|return|output|format).{0,15}JSON|JSON.{0,10}(格式|对象|数组)/i.test(userInput) && typeof textObj.url === "string" && textObj.url.trim()) {
                    native.toolCalls = [
                        {
                            id: "text_tool_" + Date.now(),
                            name: "web_fetch",
                            arguments: { ...textObj },
                        },
                    ];
                    native.content = "";
                }
            }
        }
        if (native.toolCalls && native.toolCalls.length > 0) {
            // 一条 assistant 消息携带本轮所有工具调用（以及思考模式的 reasoning_content，必须原样回传）
            session.addMessage("assistant", "", {
                toolCalls: native.toolCalls.map((call) => ({
                    id: call.id,
                    type: "function",
                    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                })),
                reasoningContent: native.reasoningContent,
            });
            let roundCalls = 0;
            let executed = 0;
            let verifiedTable = null;
            for (const call of native.toolCalls) {
                const blocked = usedSteps + roundCalls++ >= maxSteps ? "本题工具步数已满。" : toolBlockedReason(call.name, call.arguments);
                if (blocked) {
                    // 时间截止或连续失败：必须给每个 tool_call 配一条 tool 消息，否则下一轮模型请求会因缺少配对而报错。
                    session.addMessage("tool", blocked, { toolCallId: call.id, toolName: call.name });
                    continue;
                }
                executed++;
                const tool = (0, tools_1.getTool)(call.name);
                let observation = "";
                let failed = false;
                try {
                    if (!tool) {
                        observation = "工具不存在：" + call.name + "。当前可用工具如下：\n" + describeToolsForPrompt();
                        failed = true;
                    }
                    else {
                        const result = await runToolBounded(tool, call.arguments);
                        observation = result.ok ? result.content : result.error || result.content;
                        failed = !result.ok || /^(工具返回错误|工具执行失败|工具执行超过)/.test(observation);
                    }
                }
                catch (err) {
                    observation = errorText(err);
                    failed = true;
                }
                recordToolOutcome(call.name, failed, call.arguments);
                noteHardNetworkFailure(call.name, call.arguments, failed, observation);
                markCall(call.name, call.arguments, !failed && !/【自动抓取分页名录不完整】/.test(observation));
                if (bounded && !failed && call.name === "web_fetch")
                    verifiedTable = (0, bench_answer_2.verifiedDirectoryTable)(userInput, observation) || verifiedTable;
                if (!failed && /^(web_search|web_fetch|image_search)$/.test(call.name) && observation.trim())
                    networkToolUsed = true;
                if (call.name === "web_search") {
                    const tokenRe = /zhihu\.com\/people\/([A-Za-z0-9_-]+)/gi;
                    let tokenMatch;
                    while ((tokenMatch = tokenRe.exec(observation)) !== null)
                        seenZhihuTokens.add(tokenMatch[1]);
                    const q = normalizeSearchQuery(call.arguments && call.arguments.query);
                    if (q)
                        seenSearchQueries.add(q);
                    totalSearches++;
                    consecutiveSearches++;
                }
                else if (call.name !== "calculator")
                    consecutiveSearches = 0;
                if (call.name === "web_fetch" && call.arguments && call.arguments.url) {
                    const h = hostOf(call.arguments.url);
                    const isShellWall = /发现您当前使用的浏览器有兼容性问题/.test(observation) ||
                        (/(立即登录|请先登录|请登录后查看|登录后查看完整数据)/.test(observation) &&
                            !/\d+(?:\.\d+)?\s*(?:万|亿)/.test(observation));
                    if (h && isShellWall) {
                        walledHosts.add(h);
                        observation += "\n\n[页面提示] 这个页面只返回登录/动态渲染外壳，没有目标数据；不要换该站点的日期/月份参数重试，请直接改用其他来源或总结已有证据。";
                    }
                }
                const step = {
                    index: steps.length,
                    thought: "",
                    action: "tool:" + call.name,
                    detail: call.name,
                    observation,
                    args: call.arguments,
                    ok: !failed,
                    durationMs: Date.now() - stepStartedAt,
                };
                steps.push(step);
                if (onStep)
                    onStep(step);
                session.addMessage("tool", capObservation(observation, bounded ? (/【自动抓取分页名录/.test(observation) ? 120000 : 20000) : 6000), { toolCallId: call.id, toolName: call.name });
            }
            usedSteps += native.toolCalls.length;
            if (verifiedTable)
                return emitFinal(verifiedTable, "已核对目录完整性，直接输出原始整表");
            blockedRounds = executed === 0 ? blockedRounds + 1 : 0;
            if (bounded && blockedRounds >= 2)
                break;
            if (bounded && totalSearches === 4 && executed > 0 && !session.getMessages().some(m => m.role === "user" && m.content.startsWith("[检索预算提醒]")))
                session.addMessage("user", "[检索预算提醒] 已有多轮证据，优先核对尚未满足的关键约束；若目标字段已确定，请立即给出最终答案。");
            if (bounded &&
                (timeCutoffReached || Date.now() >= newToolDeadline)) {
                break;
            }
            continue;
        }
        if (native.content && native.content.trim()) {
            // 还没有调用过检索工具时，先自动补一次核实，不要直接结束（否则平台无法验证外部 HTTPS 检索连接）
            const answer = (derived === null || derived === void 0 ? void 0 : derived.answer) || (0, answer_contract_1.cleanSingleAmount)(userInput, native.content.trim());
            if (!(0, bench_answer_2.isInvalidBenchAnswer)(answer))
                lastCandidate = answer;
            if (await autoVerifySearch())
                continue;
            const expectedAmbiguity = /无法确定|无法判断|信息不足|无法唯一|歧义/i.test(userInput) && /无法确定|信息不足|无法判断|无法唯一/i.test(answer);
            if (bounded && (0, bench_answer_2.isInvalidBenchAnswer)(answer) && !expectedAmbiguity && !invalidAnswerRetried && remainingWork() > 1000) {
                invalidAnswerRetried = true;
                session.addMessage("assistant", answer);
                session.addMessage("user", "[提交前核对] 上一答案缺少直接结论。请根据题目的全部条件补查尚未解决的关键事实；若题面缺失或确实没有可靠候选，如实说明。");
                continue;
            }
            const step = {
                index: steps.length,
                thought: "",
                action: "final",
                detail: answer.slice(0, 120),
                observation: answer,
                ok: true,
                durationMs: Date.now() - stepStartedAt,
            };
            steps.push(step);
            session.addMessage("assistant", answer);
            if (onStep)
                onStep(step);
            return { ok: true, answer: answer, steps: steps };
        }
        const startedAt = Date.now();
        let raw;
        try {
            const systemPrompt = systemPromptFor(options ? options.profile : undefined, userInput);
            const messages = buildMessages(session, systemPrompt, attachments);
            // Native tool_call history goes through a plain text representation for providers without tool support.
            const legacy = messages.map((m) => m.role === "tool" ? { role: "user", content: "[工具观察] " + m.content } :
                m.tool_calls ? { role: "assistant", content: "[过去的工具调用] " + JSON.stringify(m.tool_calls) } : m);
            legacy.push({ role: "user", content: '使用文本 ReAct 协议：需要工具时仅输出 {"action":"tool","tool":"web_search","args":{"query":"..."}}；否则输出 {"action":"final","answer":"..."}。' });
            const invoke = () => (0, llm_1.chatCompletion)(legacy, undefined, { jsonMode: false });
            raw = bounded ? await (0, deadline_1.within)(invoke, Math.min(35000, remainingWork()), "模型文本回退") : await invoke();
        }
        catch (err) {
            const step = {
                index: steps.length,
                thought: "",
                action: "llm_error",
                detail: "",
                observation: errorText(err),
                ok: false,
                durationMs: Date.now() - startedAt,
            };
            steps.push(step);
            if (onStep)
                onStep(step);
            if (bounded)
                break;
            return { ok: false, answer: "", steps: steps, reason: errorText(err) };
        }
        const parsed = (0, agent_1.parseDecision)(raw);
        // ---- 解析失败：先判断是不是模型直接说了人话（不占用步数）----
        if (!parsed.decision) {
            const hasJson = (0, agent_1.extractFirstJsonObject)(raw) !== null;
            const natural = (derived === null || derived === void 0 ? void 0 : derived.answer) || (0, answer_contract_1.cleanSingleAmount)(userInput, cleanNaturalAnswer(raw));
            if (!hasJson && (isUsableNaturalAnswer(natural) || (bounded && natural.length > 0 && !/^(?:\{|\[|tool:)/.test(natural)))) {
                if (!(0, bench_answer_2.isInvalidBenchAnswer)(natural))
                    lastCandidate = natural;
                if (await autoVerifySearch())
                    continue;
                const step = {
                    index: steps.length,
                    thought: "模型直接给出最终回答",
                    action: "final",
                    detail: natural.slice(0, 120),
                    observation: natural,
                    ok: true,
                    durationMs: Date.now() - startedAt,
                };
                steps.push(step);
                session.addMessage("assistant", natural);
                if (onStep)
                    onStep(step);
                return { ok: true, answer: natural, steps: steps };
            }
            formatRetries++;
            const step = {
                index: steps.length,
                thought: "",
                action: "parse_error",
                detail: parsed.reason || "决策 JSON 解析失败",
                observation: raw.slice(0, 400),
                ok: false,
                durationMs: Date.now() - startedAt,
            };
            steps.push(step);
            if (onStep)
                onStep(step);
            // 连续多次纠正无效 -> 直接进入收尾，不要空转到步数上限
            if (formatRetries > 2) {
                return finalizeAnswer(session, steps, onStep, profile, attachments, userInput, bounded ? benchDeadline : undefined);
            }
            session.addMessage("assistant", raw.slice(0, 800));
            session.addMessage("user", "[格式纠正] 你上一轮没有输出合法的单个决策 JSON。请严格只输出一个 JSON 对象，" +
                '格式为 {"thought":"...","action":"tool","tool":"web_search","args":{"query":"..."}} ' +
                '或 {"thought":"...","action":"final","answer":"..."}。不要输出多个 JSON，不要输出代码块，不要输出解释文字。');
            continue;
        }
        const decision = parsed.decision;
        // ---- 最终答案 ----
        if (decision.action === "final") {
            const answer = (derived === null || derived === void 0 ? void 0 : derived.answer) || (0, answer_contract_1.cleanSingleAmount)(userInput, decision.answer || "");
            if (!(0, bench_answer_2.isInvalidBenchAnswer)(answer))
                lastCandidate = answer;
            if (await autoVerifySearch())
                continue;
            const step = {
                index: steps.length,
                thought: decision.thought || "",
                action: "final",
                detail: answer.slice(0, 120),
                observation: answer,
                ok: true,
                durationMs: Date.now() - startedAt,
            };
            steps.push(step);
            session.addMessage("assistant", (0, agent_1.stringifyDecision)(decision));
            if (onStep)
                onStep(step);
            return { ok: true, answer: answer, steps: steps };
        }
        // ---- 工具调用（这一步才真正消耗步数）----
        usedSteps++;
        const toolName = decision.tool || "";
        const tool = (0, tools_1.getTool)(toolName);
        if (!tool) {
            recordToolOutcome(toolName, true);
            const observation = "工具不存在：" + toolName + "。当前可用工具如下：\n" + describeToolsForPrompt();
            const step = {
                index: steps.length,
                thought: decision.thought || "",
                action: "tool:" + toolName,
                detail: JSON.stringify(decision.args || {}).slice(0, 120),
                observation: observation,
                ok: false,
                durationMs: Date.now() - startedAt,
            };
            steps.push(step);
            session.addMessage("assistant", (0, agent_1.stringifyDecision)(decision));
            session.addMessage("tool", observation);
            if (onStep)
                onStep(step);
            continue;
        }
        const args = decision.args || {};
        session.addMessage("assistant", (0, agent_1.stringifyDecision)(decision));
        let result;
        const blocked = toolBlockedReason(toolName, args);
        if (blocked) {
            blockedRounds++;
            result = { ok: false, content: "", error: blocked };
        }
        else {
            blockedRounds = 0;
            if (toolName === "web_search") {
                totalSearches++;
                consecutiveSearches++;
                const q = normalizeSearchQuery(args.query);
                if (q)
                    seenSearchQueries.add(q);
            }
            else if (toolName !== "calculator")
                consecutiveSearches = 0;
            try {
                result = await runToolBounded(tool, args);
            }
            catch (err) {
                result = { ok: false, content: "", error: errorText(err) };
            }
            const failed = !result.ok || /^(工具返回错误|工具执行失败|工具执行超过)/.test(result.error || "");
            recordToolOutcome(toolName, failed, args);
            noteHardNetworkFailure(toolName, args, failed, result.content || result.error || "");
            markCall(toolName, args, !failed && !/【自动抓取分页名录不完整】/.test(result.content));
            if (!failed && /^(web_search|web_fetch|image_search)$/.test(toolName) && result.content.trim())
                networkToolUsed = true;
            if (toolName === "web_search" && result.ok) {
                const tokens = result.content.match(/zhihu\.com\/people\/[A-Za-z0-9_-]+/gi) || [];
                for (const t of tokens)
                    seenZhihuTokens.add(t.split("/").pop());
            }
            if (toolName === "web_fetch" && /发现您当前使用的浏览器有兼容性问题|登录后查看完整数据|请先登录/.test(result.content || result.error || "")) {
                const h = hostOf(args.url);
                if (h)
                    walledHosts.add(h);
            }
        }
        const detail = typeof args.query === "string"
            ? args.query
            : typeof args.url === "string"
                ? args.url
                : JSON.stringify(args).slice(0, 120);
        const observationText = result.ok ? result.content : "工具返回错误：" + (result.error || "未知错误");
        const step = {
            index: steps.length,
            thought: decision.thought || "",
            action: "tool:" + toolName,
            detail: detail,
            args: decision.args || {},
            observation: observationText,
            ok: result.ok,
            durationMs: Date.now() - startedAt,
        };
        steps.push(step);
        if (onStep)
            onStep(step);
        const directTable = bounded && result.ok && toolName === "web_fetch" ? (0, bench_answer_2.verifiedDirectoryTable)(userInput, result.content) : null;
        if (directTable)
            return emitFinal(directTable, "已核对目录完整性，直接输出原始整表");
        if (bounded && blockedRounds >= 2)
            break;
        // bench 模式保留更长的工具观察：财报调整表往往超过默认 6000 字符，截断会丢掉后几行
        const observationLimit = bounded ? (/【自动抓取分页名录/.test(observationText) ? 120000 : 20000) : 6000;
        session.addMessage("tool", capObservation(toolName + " 的返回结果：\n" + observationText, observationLimit));
        if (bounded &&
            (timeCutoffReached || Date.now() >= newToolDeadline)) {
            break;
        }
        // 步数快用完时强制收尾，避免把剩余步数全耗在无效重试上
        const remaining = maxSteps - usedSteps;
        if (remaining <= 3 && remaining > 0) {
            session.addMessage("user", "[步数预警] 只剩 " + remaining + " 步。从现在起不要再尝试新的网址、镜像、代理或新的关键词，" +
                "必须立刻用已经拿到的信息给出最可信的候选答案（action=final）。" +
                "若存在符合主要约束的可靠候选，给出该候选；无可靠候选则如实说明。");
        }
    }
    // ---- 正常步数用尽：收尾总结 ----
    const final = await finalizeAnswer(session, steps, onStep, profile, attachments, userInput, bounded ? benchDeadline : undefined);
    if (derived) {
        if (final.ok && final.answer === derived.answer)
            return final;
        return emitFinal(derived.answer, derived.method);
    }
    if (final.ok)
        final.answer = (0, answer_contract_1.cleanSingleAmount)(userInput, final.answer);
    if (!final.ok && lastCandidate && !networkToolUsed)
        return { ok: true, answer: lastCandidate, steps };
    return final;
}
exports.runAgentLoop = runAgentLoop;
