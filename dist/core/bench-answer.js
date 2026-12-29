"use strict";
/** Bench 最终答案的通用格式兜底与证据分级：只处理通用格式、错误隔离和证据排序，不保存或推断题目专属答案。 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifiedDirectoryTable = exports.normalizeTitleAnswer = exports.extractLargestMarkdownTable = exports.buildQuestionStrategyHint = exports.detectQuestionType = exports.cleanBenchAnswer = exports.fallbackAnswerFromSteps = exports.buildEvidenceBrief = exports.rankEvidence = exports.classifyEvidence = exports.hasRankedItemEvidence = exports.isRankedItemQuestion = exports.isInvalidBenchAnswer = void 0;
const ERROR_OBSERVATION_RE = /Bench 合规模式|请求失败|抓取失败|检索失败|工具返回错误|工具执行失败|工具执行超过|大模型接口|网络失败|ECONNRESET|ETIMEDOUT|ENOTFOUND|连续失败|未检索到的外部站点|Sina Visitor System|Visitor System|验证码|captcha|请登录|登录墙|guest\s*wall|无法读取|要求登录|访问受限/i;
const RANKED_QUESTION_RE = /(播放量最高|播放量最多|观看最高|觀看最高|播放最高|排名第一|第一名|榜首|榜一|互动榜|粉丝榜|leaderboard|top\s*1|most viewed|highest viewed)/i;
const INVALID_EXACT_RE = /^(无法确认|无法确定|依据不足|信息不足|证据不足|未能确认|未能获取直接答案|不知道|暂无答案|无答案|unknown|cannot confirm)[。.!！?\s]*$/i;
/** 安全拒绝、未解析的决策 JSON、工具错误、纯“无法确认”等不能作为 Bench 最终答案提交。 */
function isInvalidBenchAnswer(text) {
    const value = String(text || "").trim();
    if (!value)
        return true;
    if (INVALID_EXACT_RE.test(value))
        return true;
    if (/Inappropriate input\/output rejected|^(?:出于安全原因|因安全策略|security reasons[:：])|安全策略拦截/i.test(value))
        return true;
    if (/^(undefined|null)$/i.test(value))
        return true;
    if (/"thought"\s*:|"action"\s*:/.test(value) && !/"answer"\s*:/.test(value))
        return true;
    if (/^(?:工具(?:返回错误|执行失败|执行超过|不存在)|大模型接口|请求失败|抓取失败|检索失败|网络失败|ECONNRESET|ETIMEDOUT|ENOTFOUND|Bench 合规模式)[:：\s]/i.test(value))
        return true;
    // 一整行只是工具/协议日志或错误堆栈，不是答案
    if (/^(web_fetch|web_search|read_image|image_search|calculator)\b/i.test(value) && /(返回结果|返回错误|失败|错误)/i.test(value)) {
        return true;
    }
    return false;
}
exports.isInvalidBenchAnswer = isInvalidBenchAnswer;
/** 题目是否要求在某个列表/榜单内定位“最高/第一”的具体条目。 */
function isRankedItemQuestion(prompt) {
    return RANKED_QUESTION_RE.test(String(prompt || ""));
}
exports.isRankedItemQuestion = isRankedItemQuestion;
/**
 * 工具观察里是否出现了可指向列表/榜单具体条目的证据。
 * 这里只识别通用标记和排名字段，不保留任何题目专属昵称、账号或答案。
 */
function hasRankedItemEvidence(steps) {
    return steps.some((step) => {
        const action = String((step && step.action) || "");
        const text = String((step && step.observation) || "");
        if (!text || step.ok === false || /^final$|llm_error/i.test(action))
            return false;
        if (/页面脚本内嵌视频列表|列表内最高条目：(?!未检索到)|\[列表汇总\]|Most viewed in the sample|topped by/i.test(text)) {
            return true;
        }
        if (/(第一名|排名第一|榜首|榜一|粉丝昵称|互动榜|TOP\s*1|第\s*1\s*名|获赞最高|获赞最多|播放量最高|播放最多|观看次数|views?\s*[:：]?\s*\d)/i.test(text) &&
            !/未检索到|无任何榜单|无榜单条目|无法读取|日历表|百科|词典/.test(text)) {
            return true;
        }
        if (/\[图片\s*OCR|折线图像素分析|Most viewed|序号\s*1[.、:：]|1[.、]\s*\S{2,}/i.test(text)) {
            return true;
        }
        return false;
    });
}
exports.hasRankedItemEvidence = hasRankedItemEvidence;
/** 判断一条工具观察属于强证据（A）、弱证据（B）还是无效证据（C）。 */
function classifyEvidence(step) {
    const action = String((step && step.action) || "");
    const text = String((step && step.observation) || "").trim();
    if (!text || /^final$|llm_error|parse_error/i.test(action) || step.ok === false)
        return "C";
    if (/^工具(返回错误|执行失败|执行超过)/.test(text))
        return "C";
    if (/^工具不存在/.test(text))
        return "C";
    const toolName = action.replace(/^tool:/, "").toLowerCase();
    const looksLikeHardError = ERROR_OBSERVATION_RE.test(text) ||
        /(^|\n)\s*(?:HTTP\s*)?(?:403|401|432|502|503)\b/.test(text) ||
        /要求登录|未能读取|请登录|登录墙|访问受限|未检索到|无结果|结果为空/.test(text);
    const hasSubstantive = /(列表内最高条目：(?!未检索到)|正文命中|用户名：|一句话介绍：|【正文含关键词|【图片\s*OCR|No1\b|第一名|榜首|排名第一|发布时间|报告人|视频列表|播放量|views?\s*[:：]?\s*\d|共\s*\d+\s*条)/i.test(text);
    if (looksLikeHardError && !hasSubstantive && text.length < 500)
        return "C";
    if (toolName === "calculator")
        return /^[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(text) ? "A" : "C";
    if (toolName === "read_image") {
        return /(OCR|识别|文字|No1\b|第一名|榜首|标题|坐标|像素|向量|数值)/i.test(text) && text.length >= 20 ? "A" : "B";
    }
    if (toolName === "web_fetch") {
        if (/(【[^】]*(列表页日期范围抓取|正文含关键词|知乎个人主页公开接口|微博|图片|页面脚本内嵌视频列表)[^】]*】|正文命中|列表内最高条目：(?!未检索到)|Most viewed in the sample|页面脚本内嵌视频列表)/i.test(text)) {
            return "A";
        }
        if (looksLikeHardError && !hasSubstantive)
            return "C";
        // 长度不等于相关性：普通网页正文即使很长，也只能先作为 B 级线索。
        // 只有抓取器明确标注的正文命中/结构化列表证据才在上面的分支进入 A 级。
        return "B";
    }
    if (toolName === "web_search") {
        if (/(列表内最高条目：(?!未检索到)|\[列表汇总\]|Most viewed in the sample|topped by)/i.test(text))
            return "A";
        if (/^\s*$/.test(text) || /没有找到|无结果|无可用后端/.test(text))
            return "C";
        return "B";
    }
    if (toolName === "image_search")
        return /图片|https?:\/\//i.test(text) ? "B" : "C";
    if (/^final$/i.test(action))
        return "B";
    return hasSubstantive ? "A" : text.length >= 80 ? "B" : "C";
}
exports.classifyEvidence = classifyEvidence;
function extractPromptEntities(prompt) {
    const text = String(prompt || "");
    const out = [];
    const quotedRe = /[“"']([^“"']{2,50})[”"']/g;
    let m;
    while ((m = quotedRe.exec(text))) {
        const v = m[1].trim().toLowerCase();
        if (v)
            out.push(v);
    }
    const handle = /@([A-Za-z0-9._-]{2,})/.exec(text);
    if (handle)
        out.push(handle[1].toLowerCase());
    const latin = text.match(/[A-Za-z][A-Za-z0-9._-]{2,}/g) || [];
    const stop = new Set(["what", "which", "where", "when", "give", "only", "please", "title", "precise", "exact", "answer", "paper", "according", "the", "from", "name", "return", "find"]);
    for (const w of latin.filter(w => !stop.has(w.toLowerCase())).slice(0, 6))
        out.push(w.toLowerCase());
    const dates = text.match(/20\d{2}\s*年?|\d{1,2}\s*月/g) || [];
    for (const d of dates.slice(0, 6))
        out.push(d.replace(/\s+/g, ""));
    return Array.from(new Set(out.filter(Boolean)));
}
function stepBody(step) {
    return `${step.action || ""} ${step.detail || ""} ${step.observation || ""}`.toLowerCase();
}
function isEntityHit(entities, body) {
    if (entities.length === 0)
        return false;
    return entities.some((entity) => {
        const e = entity.replace(/\s+/g, "");
        if (body.replace(/\s+/g, "").includes(e))
            return true;
        return false;
    });
}
function isTimeHit(prompt, body) {
    const source = String(prompt || "");
    const tokens = source.match(/20\d{2}\s*年?|\d{1,2}\s*月/g) || [];
    if (tokens.length === 0)
        return false;
    const normalized = body.replace(/\s+/g, "");
    return tokens.some((t) => {
        const compact = t.replace(/\s+/g, "").replace(/年|月/g, "");
        return compact.length >= 2 && normalized.includes(compact);
    });
}
function scoreStep(step, grade, entityHit, timeHit) {
    let score = grade === "A" ? 100 : grade === "B" ? 60 : 0;
    const action = String(step.action || "");
    const text = String(step.observation || "");
    if (grade === "C")
        return 0;
    if (/列表内最高条目：(?!未检索到)|Most viewed in the sample|页面脚本内嵌视频列表/i.test(text))
        score += 25;
    if (/正文命中|【正文含关键词|【知乎个人主页公开接口|【图片\s*OCR/i.test(text))
        score += 15;
    if (/No1\b|第一名|榜首|排名第一|用户名：|一句话介绍：/i.test(text))
        score += 10;
    if (action.includes("web_fetch") || action.includes("read_image") || action.includes("calculator"))
        score += 8;
    if (entityHit)
        score += 12;
    if (timeHit)
        score += 6;
    if (text.length < 40)
        score -= 5;
    return score;
}
function isUsefulLine(line) {
    const v = line.trim();
    if (v.length < 2)
        return false;
    if (/^(检索词|检索策略|后端状态|自动补充检索|来源：|链接：|图片：)/.test(v))
        return false;
    if (/^(工具返回错误|工具执行失败|工具执行超过|工具不存在)/.test(v))
        return false;
    if (INVALID_EXACT_RE.test(v))
        return false;
    if (/^\s*(依据|说明|理由|参考来源|分析|过程|步骤)\s*[:：]/.test(v))
        return false;
    return true;
}
function extractCandidate(step) {
    const action = String(step.action || "");
    const text = String(step.observation || "").trim();
    if (!text)
        return "";
    const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    const preferred = lines.find((l) => /(列表内最高条目：(?!未检索到)|正文命中：|用户名：|一句话介绍：|No1\b|第一名|榜首|标题：|报告人：|发布时间：|共\s*\d+\s*条|发布时间[:：]|播放量最高)/i.test(l)) ||
        lines.find((l) => /(\d{4}\s*年.*\d{1,2}\s*月|年龄|所在地|领域|答案|结果：)/i.test(l) && isUsefulLine(l)) ||
        lines.find((l) => isUsefulLine(l) && !/^【.*】$/.test(l));
    if (!preferred)
        return "";
    return preferred
        .replace(/^[#>*\-\s]+/, "")
        .replace(/^\s*(第一行答案|最终答案|答案|结论|回答)\s*[:：]\s*/, "")
        .replace(/https?:\/\/\S+/gi, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180);
}
/** 对全部工具观察做 A/B/C 分级与候选排序；C 类错误永远排在最后且不参与兜底答案。 */
function rankEvidence(steps, prompt) {
    const entities = extractPromptEntities(prompt);
    const list = (steps || []).map((step, index) => {
        const evidenceType = classifyEvidence(step);
        const body = stepBody(step);
        const entityHit = isEntityHit(entities, body);
        const timeHit = isTimeHit(prompt, body);
        const candidate = evidenceType === "C" ? "" : extractCandidate(step);
        const excerpt = candidate || String(step.observation || "").replace(/\s+/g, " ").trim().slice(0, 220);
        let source;
        try {
            const raw = String((step.args && step.args.url) || step.detail || "");
            if (/^https?:\/\//i.test(raw))
                source = raw;
            else {
                const u = /https?:\/\/\S+/.exec(String(step.observation || ""));
                if (u)
                    source = u[0];
            }
        }
        catch {
            /* ignore */
        }
        const score = scoreStep(step, evidenceType, entityHit, timeHit);
        return {
            stepIndex: index,
            action: String(step.action || ""),
            evidenceType,
            score,
            candidate,
            excerpt,
            source,
            entityHit,
            timeHit,
            crossCheck: false,
        };
    });
    // 多源一致：必须来自不同 URL，且候选文本有较强重合；同一页面重复抓取不算交叉核验。
    const normalizeCandidate = (value) => String(value || "").toLowerCase().replace(/[，。；;,.!?！？\s\p{P}]/gu, "");
    for (const item of list) {
        if (item.evidenceType === "C" || !item.candidate || !item.source)
            continue;
        const key = normalizeCandidate(item.candidate);
        if (key.length < 6)
            continue;
        const other = list.find((x) => {
            if (x === item || x.evidenceType === "C" || !x.candidate || !x.source)
                return false;
            if (x.source === item.source)
                return false;
            try {
                if (new URL(x.source).hostname.replace(/^www\./, "") === new URL(item.source).hostname.replace(/^www\./, ""))
                    return false;
            }
            catch {
                return false;
            }
            const otherKey = normalizeCandidate(x.candidate);
            if (otherKey.length < 6)
                return false;
            const shorter = key.length <= otherKey.length ? key : otherKey;
            const longer = key.length <= otherKey.length ? otherKey : key;
            // 避免仅凭 4-8 个字符的偶然前缀命中，至少要求较短候选整体包含于较长候选。
            return shorter.length >= 8 && longer.includes(shorter);
        });
        if (other) {
            item.crossCheck = true;
            item.score += 6;
        }
    }
    return list.sort((a, b) => {
        const gradeOrder = (g) => (g === "A" ? 2 : g === "B" ? 1 : 0);
        const gd = gradeOrder(b.evidenceType) - gradeOrder(a.evidenceType);
        if (gd !== 0)
            return gd;
        if (b.score !== a.score)
            return b.score - a.score;
        return b.stepIndex - a.stepIndex;
    });
}
exports.rankEvidence = rankEvidence;
/** 构造给收尾模型看的 A/B 级证据摘要；C 类错误和空结果不会进入。 */
function buildEvidenceBrief(steps, prompt, maxChars = 1600) {
    const ranked = rankEvidence(steps, prompt).filter((x) => x.evidenceType !== "C" && x.excerpt);
    if (ranked.length === 0)
        return "";
    const picked = [];
    let used = 0;
    for (const item of ranked.slice(0, 5)) {
        const line = `[${item.evidenceType}级 证据#${item.stepIndex + 1} score=${item.score}] ${item.action}：${item.excerpt}`;
        if (used + line.length > maxChars)
            break;
        picked.push(line);
        used += line.length + 1;
    }
    return picked.join("\n");
}
exports.buildEvidenceBrief = buildEvidenceBrief;
/** 最终答案无效时，从排序后的 A/B 级证据里取最可信的具体线索作为兜底；不做题目专属推断。 */
function fallbackAnswerFromSteps(steps, prompt) {
    var _a;
    const question = String(prompt || "");
    const titleRequested = /(?:精确|准确|论文|文章|作品|完整)?标题|(?:exact|precise) title|what is the title/i.test(question);
    const numericRequested = /计算|求和|平均|均值|换算|合计|差值|百分比|how much|calculate|average|total/i.test(question);
    const ranked = rankEvidence(steps, prompt);
    for (const item of ranked) {
        if (item.evidenceType === "C")
            continue;
        const observation = String(((_a = steps[item.stepIndex]) === null || _a === void 0 ? void 0 : _a.observation) || "");
        if (numericRequested && /只输出(?:数字|数值)|only (?:the )?(?:number|integer)/i.test(question) && item.action === "tool:calculator" && /^[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(observation.trim()))
            return observation.trim();
        // A search result heading is not necessarily the requested title. Only explicit field evidence
        // from a fetched document can be considered, and only for a title question.
        if (titleRequested && item.action === "tool:web_fetch" && (!extractPromptEntities(question).length || item.entityHit)) {
            const title = /(?:^|\n)\s*(?:论文标题|文章标题|标题|Title)\s*[:：]\s*([^\n]+)/i.exec(observation);
            if (title && !isInvalidBenchAnswer(title[1]))
                return title[1].trim();
        }
    }
    return "";
}
exports.fallbackAnswerFromSteps = fallbackAnswerFromSteps;
const NOISE_LINE_RE = /^(?:依据|说明|理由|参考来源|参考链接|参考|来源链接|备注|综上|因此|其中|证据|引用|核验|分析|过程|方法|查询|检索|工具|步骤|补充说明|注意|提示|解释|结论说明)[\s:：]/i;
function isNoiseAnswerLine(line) {
    const v = line.trim();
    if (!v)
        return true;
    if (/^(?:依据|说明|理由|参考来源|参考链接|备注|补充说明|注意|解释)\s*[:：]|^(?:综上所述|因此，)/i.test(v))
        return true;
    if (NOISE_LINE_RE.test(v))
        return true;
    // “来源：Rod Bickerton via 00008070”这类字段本身是答案的一部分，保留；带 URL 的引用行才过滤
    if (/^(来源|Source)\s*[:：]/i.test(v)) {
        return /https?:\/\//i.test(v) || v.length > 140;
    }
    if (/^(链接|网址|URL)\s*[:：]/i.test(v))
        return true;
    if (/^(web_fetch|web_search|read_image|image_search|calculator)\b/i.test(v))
        return true;
    if (/^(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|TLS error|DNS error|security reasons|Inappropriate input|安全策略拦截|合规拦截|请求超时)(?:[:：\s]|$)/i.test(v)) {
        return true;
    }
    if (INVALID_EXACT_RE.test(v))
        return true;
    if (/^根据.{0,30}(搜索|检索|查询|页面|资料|报道|百科|结果|显示|来看)/i.test(v))
        return true;
    if (/^从.{0,20}(搜索|检索|查询|页面|结果).{0,10}(看|显示|可知|发现)/i.test(v))
        return true;
    if (v.length > 110 && /(因此|说明|表明|可见|综上|因为|由于|根据|建议|注意)/.test(v))
        return true;
    return false;
}
function stripAnswerLine(line) {
    return line
        .replace(/^```[a-zA-Z]*\s*/, "")
        .replace(/```\s*$/, "")
        .replace(/^\s*[-*•]\s+/, "")
        .replace(/^\s*\*\*(.+?)\*\*\s*$/, "$1")
        .replace(/^\s*(第一行答案|最终答案|最终回答|参考答案|答案|结论|回答|Answer|Final Answer)\s*[:：]\s*/i, "")
        .replace(/^`+|`+$/g, "")
        .trim();
}
/**
 * Bench 最终答案清洗：去掉前缀/依据/来源引用/工具错误/“无法确认”，
 * 保留多字段答案；单行题不改变内容，多行答案用分号合并。
 */
function cleanBenchAnswer(text, prompt = "") {
    let raw = String(text || "").trim();
    if (!raw)
        return "";
    raw = raw.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
    const explicitJson = /(?:输出|返回|使用|give|return|output|format).{0,15}JSON|JSON.{0,10}(格式|对象|数组)/i.test(prompt);
    const preserveLines = /每.{0,8}一行|分别.{0,8}换行|逐行|分行|one per line|each on a separate line|Markdown|完整.{0,6}(清单|名单|表格)|全部.{0,8}(清单|列表)/i.test(prompt);
    const preserveLinks = /链接|网址|URL|link|website address|DOI/i.test(prompt);
    const preserveExplanation = /解释|说明原因|给出理由|证明|推导|explain|justify|show your work/i.test(prompt) && !/不要.{0,5}(解释|说明)|without explanation/i.test(prompt);
    const preserveUncertainty = /无法确定|无法判断|信息不足|歧义|不能唯一|cannot determine|insufficient information/i.test(prompt);
    if (explicitJson) {
        try {
            const obj = JSON.parse(raw);
            if (!(obj && obj.action === "final" && typeof obj.answer === "string"))
                return raw;
        }
        catch { /* fall through to ordinary text cleanup */ }
    }
    // Don't strip legitimate table cells (e.g. missing values) or user-requested multiline markup.
    if (/^\s*\|.*\|\s*$/m.test(raw) && extractLargestMarkdownTable(raw))
        return raw;
    // 若模型直接给了决策 JSON，取 answer 字段
    try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj.answer === "string")
            raw = obj.answer.trim();
    }
    catch {
        const m = raw.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
        if (m) {
            try {
                raw = JSON.parse('"' + m[1] + '"').trim();
            }
            catch {
                raw = m[1];
            }
        }
    }
    const rawLines = raw
        .split(/\r?\n/)
        .map((x) => stripAnswerLine(x))
        .filter(Boolean);
    if (rawLines.length === 0)
        return "";
    const kept = [];
    for (const line of rawLines) {
        if (isInvalidBenchAnswer(line) && !(preserveUncertainty && INVALID_EXACT_RE.test(line)))
            continue;
        if (isNoiseAnswerLine(line) && !(preserveUncertainty && INVALID_EXACT_RE.test(line)) &&
            !(preserveLinks && /^(?:链接|网址|URL|来源|Source)\s*[:：]/i.test(line)) &&
            !(preserveExplanation && /^(?:依据|说明|理由|分析|过程|方法|步骤|解释|因此|综上)/i.test(line))) {
            // 如果第一行本身就是“来源：xxx”这类字段，isNoiseAnswerLine 会保留；其余噪声行直接跳过
            continue;
        }
        kept.push(line);
    }
    if (kept.length === 0)
        return "";
    // Markdown 表格必须保留换行；用分号拼成一行会破坏表格结构和评测解析
    const tableLineCount = kept.filter((x) => /^\s*\|.*\|\s*$/.test(x)).length;
    if (tableLineCount >= 2 || preserveLines || preserveExplanation) {
        return kept.map((x) => x.replace(/\s+/g, " ").trim()).join("\n").trim();
    }
    const joined = kept
        .map((x) => x.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join("；");
    return joined.replace(/；{2,}/g, "；").replace(/^；|；$/g, "").trim();
}
exports.cleanBenchAnswer = cleanBenchAnswer;
function detectQuestionType(prompt) {
    const p = String(prompt || "");
    if (/(youtube|油管|@[A-Za-z0-9._-]+)/i.test(p) && /(播放量|观看|最高|most viewed|列表|频道)/i.test(p))
        return "youtube_list";
    if (/(微博|weibo)/i.test(p) && /(互动榜|粉丝榜|榜单|排名|榜一|第一名)/i.test(p))
        return "weibo_board";
    if (/(知乎|zhihu)/i.test(p) && /(领域|专业|答主|博主|获赞|高赞|回答)/i.test(p))
        return "zhihu_qualitative";
    if (/(抖音|douyin)/i.test(p) && /(年龄|岁|所在地|城市|哪里人|资料)/i.test(p))
        return "douyin_profile";
    if (/(论文|paper|期刊|第一作者|通信作者|corresponding author)/i.test(p) && /(作者|作者姓名|author)/i.test(p))
        return "paper_author";
    if (/(通知|公告|报告|讲座|活动|官网|学院|大学).*(日期|时间|举行|举办|统计|发布|列表|多少条|几条)|date_range/i.test(p)) {
        return "official_list";
    }
    if (/(折线图|曲线图|图表|向量|计算|多少|求和|均值)/i.test(p))
        return "chart_or_calc";
    return "general";
}
exports.detectQuestionType = detectQuestionType;
/**
 * 按题目涉及的数据源按需给出策略提示（渐进式披露）：
 * 基础系统提示只保留通用方法论，具体平台/题型注意事项只在该题相关时追加。
 */
function buildQuestionStrategyHint(prompt) {
    const p = String(prompt || "");
    const hints = [];
    if (/(youtube|油管|@[A-Za-z0-9._-]+)/i.test(p) && /(播放量|观看|最高|most viewed|列表|频道|视频)/i.test(p)) {
        hints.push("YouTube 列表题：优先读取题目点名频道/播放列表的完整视频排行（web_fetch /@handle/videos 会自动整理播放量排行），只在题目指定的列表内比较；列表汇总给出的第一名优先于单条详情页或第三方样本。");
    }
    if (/(微博|weibo)/i.test(p)) {
        if (/(互动榜|粉丝榜|榜单|排名|榜一|第一名|昵称)/.test(p)) {
            hints.push("微博榜单题：检索“账号名 + 年月 + 互动榜/榜单”找到原帖，再抓取原帖长文与配图；图片里的榜单文字用图像识别读取，时间线第一页没有时改走搜索，不要卡在翻页。");
        }
        else {
            hints.push("微博账号题：先用精确账号名找公开主页/认证与简介；m.weibo.cn 的公开页面、搜索摘要和镜像站都可作为来源。接口返回访客验证、登录壳或空正文时不要换参数反复试同一接口。");
        }
    }
    if (/(知乎|zhihu)/i.test(p)) {
        hints.push("知乎账号题：先搜到真实的 zhihu.com/people 主页再抓取，不要凭拼音猜 token。公开主页接口会返回一句话介绍、粉丝/获赞/回答数及 RSS 回答列表；若用户名或职业与题目描述不符，说明可能是同名账号。出现多个同名主页时先按职业/学科、粉丝数、获赞数比较，选与题目称呼匹配且影响力更高的那个。问“获赞最高的回答是什么/标题是什么”时，RSS 倒序列表不能直接当排名，需找明确写有“最高赞/赞数最高”的报道、问答页或专访原文；若题目只问标题/领域，拿到明确证据就作答，不必继续追具体点赞数。问某答主回答涉及什么领域时，可据认证、话题标签和代表回答主题定性。");
    }
    if (/(抖音|douyin)/i.test(p)) {
        if (/(年龄|岁|所在地|城市|哪里人|资料|主页)/.test(p)) {
            hints.push("抖音主页题：判断“个人主页公开标注”的年龄/所在地，只以抖音官方主页及其公开接口返回的字段为准。先用主页链接调公开接口读取公开字段；若 `user_age`/年龄字段为空或隐藏，必须回答“主页未公开标注年龄”，不得用第三方聚合站（热浪数据、蝉妈妈等）的年龄/生日、简介内容或毕业年份反推；第三方数据只能注明是第三方收录，不能写成主页公开标注。省市字段为空但当前公开主页展示 IP 属地时，明确标注“所在地：XX（主页显示 IP 属地，非真实住址）”；不要把 IP 属地说成真实住址、籍贯或永久所在地。回答要区分“主页公开标注”与“第三方平台显示”。");
        }
        if (/(粉丝|关注|最火|排行|排名|榜单|涨粉|博主|网红)/.test(p)) {
            hints.push("抖音粉丝/榜单题：优先找可抓取的公开粉丝榜或账号主页接口，并注意数据时点；榜单可能保留已注销/更名账号的旧数据，主页接口显示当前状态时以当前状态为准并注明差异。");
        }
    }
    if (/(论文|paper|期刊|第一作者|通信作者|corresponding author)/i.test(p) && /(作者|姓名|author)/i.test(p)) {
        hints.push("论文作者题：用 OpenAlex/Crossref/期刊页面核对论文与作者英文名/单位，再查作者单位官网中文教师页或中文报道确认汉字姓名，禁止只按英文拼音自行音译。");
    }
    if (/(通知|公告|报告|讲座|活动|官网|学院|大学).*(日期|时间|举行|举办|统计|发布|列表|多少条|几条)|date_range/i.test(p)) {
        hints.push("官网列表/日期题：先找官网栏目列表页，区间统计可用抓取工具的 date_range 自动翻页；区分通知发布日期与正文实际举行日期。若工具结果同时给出“该区间内共 X 条”和“本单位发布 Y 条”，题目问学院/单位“发布”了多少条时，答案只取“本单位发布”的 Y，不要把转发其他单位或上级通知算进去。");
    }
    if (/(折线图|曲线图|图表|向量|计算|多少|求和|均值)/i.test(p)) {
        hints.push("图表/计算题：页面正文会列出图片地址，先识别原图/示意图再做数值或向量计算；保留题目要求的全部字段，不用无关搜索覆盖计算结果。");
    }
    if (/(图片|截图|照片|图里|图中)/.test(p) && !/(网页|官网|视频|频道|主页)/.test(p)) {
        hints.push("图片题：如果题目要求观察附图但对话中没有图片附件或图片 URL，不要用图片搜索猜答案，直接说明缺少图片无法确认。网页内的图表/截图则按网页内容正常抓取和识别。");
    }
    if (/(学历|毕业|就读|学位|学校|院校|教育背景|alma mater|degree|graduat)/i.test(p)) {
        hints.push("学历/教育背景：先核实人物身份与同名歧义，再查本人公开主页、任职单位或院校官方简历、公开访谈；分别核对学校、专业、学位和就读/毕业时间，不把转述、在校经历或同名人的学历当成已证事实。关键线索至少尽可能核实两类独立来源。");
    }
    if (/(给我.{0,12}图片|看看.{0,12}图片|找.{0,12}图片|show me.{0,20}(image|picture))/i.test(p)) {
        hints.push("图片搜索：先确定图片对象；有同名人物、角色、物体或技术词且缺少区别条件时，给出简短澄清问题，不展示无关图片。使用带来源标题与对象上下文的检索词。");
    }
    return hints.join("\n");
}
exports.buildQuestionStrategyHint = buildQuestionStrategyHint;
/**
 * 从工具返回文本中提取行数最多的完整 Markdown 表格。
 * 用于官网名录类题目：优先采用工具抓到的原始表格，避免模型把“官网未注明”改写成
 * 记忆里的通用开放时间，或删减行数。
 */
function extractLargestMarkdownTable(text) {
    const lines = String(text || "").replace(/\r/g, "").split("\n");
    let best = null;
    let i = 0;
    while (i < lines.length) {
        if (!/^\s*\|.*\|\s*$/.test(lines[i])) {
            i++;
            continue;
        }
        const block = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
            block.push(lines[i]);
            i++;
        }
        if (block.length < 3)
            continue;
        const sepIndex = block.findIndex((line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line));
        if (sepIndex < 1 || sepIndex >= block.length - 1)
            continue;
        const dataRows = block.slice(sepIndex + 1).filter((line) => /\|/.test(line) && !/^\s*\|?\s*:?-{2,}/.test(line));
        if (dataRows.length < 1)
            continue;
        const table = block.join("\n").trim();
        if (!best || dataRows.length > best.rows) {
            best = { table, rows: dataRows.length };
        }
    }
    return best;
}
exports.extractLargestMarkdownTable = extractLargestMarkdownTable;
/**
 * 问“精确标题/论文标题”时，只保留标题本身：去掉“The 2006 paper is…”等解释、
 * 作者/期刊信息和多余引号，避免简洁标题被拼成啰嗦长句。
 */
function normalizeTitleAnswer(answer) {
    let s = String(answer || "").trim();
    if (!s)
        return "";
    const quoted = s.match(/["“]([^"”\n]{8,240})["”]/);
    if (quoted && quoted[1] && (/^(?:["“]|(?:the )?(?:paper|article|title)\b|(?:论文|文章|标题)\s*(?:是|为|[:：]))/i.test(s))) {
        s = quoted[1];
    }
    else {
        const parts = s
            .split(/\r?\n|；/)
            .map((x) => x.trim())
            .filter(Boolean)
            .filter((x) => !/(paper is|published in|journal|vol\.?\s*\d|doi|arxiv|作者|期刊|发表于|本文)/i.test(x));
        if (parts.length > 0)
            s = parts[parts.length - 1];
    }
    return s
        .replace(/^["“'`]+|["”'`]+$/g, "")
        .replace(/\s+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
}
exports.normalizeTitleAnswer = normalizeTitleAnswer;
/** Directly use a verified full directory only for a compatible table contract. */
function verifiedDirectoryTable(prompt, observation) {
    if (!/markdown\s*表格|一整个.{0,6}表格|完整.{0,6}表格|markdown table/i.test(prompt) ||
        !/名录|名单|收录|目录|directory|所有.{0,16}(?:单位|机构|博物馆)/i.test(prompt) ||
        !/地址|address/i.test(prompt) || !/开放时间|营业时间|参观时间|opening hours|visiting hours/i.test(prompt))
        return null;
    // Extra requested columns/filters cannot be silently discarded by the fixed directory schema.
    if (/电话|网址|链接|负责人|成立日期|票价|门票价格|筛选|按.{0,8}排序|只列|telephone|phone number|website|sort by|filter/i.test(prompt))
        return null;
    if (!/【自动抓取分页名录完成】/.test(observation))
        return null;
    const meta = /【自动抓取分页名录完成】[^\n]*共\s*(\d+)\s*条/.exec(observation);
    const table = extractLargestMarkdownTable(observation);
    if (!meta || !table || table.rows !== Number(meta[1]))
        return null;
    const lines = table.table.split(/\r?\n/);
    if (!/地址/.test(lines[0]) || !/开放时间|营业时间|参观时间/.test(lines[0]))
        return null;
    if (/序号/.test(lines[0]) && lines.slice(2).some((line, i) => { var _a; return Number((_a = line.split("|")[1]) === null || _a === void 0 ? void 0 : _a.trim()) !== i + 1; }))
        return null;
    return table.table;
}
exports.verifiedDirectoryTable = verifiedDirectoryTable;
