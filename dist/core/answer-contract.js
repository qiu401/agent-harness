"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cleanSingleAmount = exports.deriveExactAnswer = exports.dateDifference = void 0;
/** Narrow, deterministic operations derived solely from explicit question data. No answer lookup. */
function utcDay(y, m, d) {
    if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31)
        return null;
    const ms = Date.UTC(y, m - 1, d);
    const v = new Date(ms);
    return v.getUTCFullYear() === y && v.getUTCMonth() === m - 1 && v.getUTCDate() === d ? ms / 86400000 : null;
}
function dateDifference(start, end) {
    const parse = (s) => {
        const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim());
        return m ? utcDay(+m[1], +m[2], +m[3]) : null;
    };
    const a = parse(start), b = parse(end);
    if (a === null || b === null)
        throw new Error("日期无效，请使用 YYYY-MM-DD");
    return Math.abs(b - a);
}
exports.dateDifference = dateDifference;
function matches(text, re) {
    const found = [];
    let m;
    while ((m = re.exec(text)) !== null)
        found.push(m);
    return found;
}
function deriveExactAnswer(question) {
    const q = question.normalize("NFKC").trim();
    // Only two explicitly supplied calendar dates and an unambiguous elapsed-day question.
    if (/相隔多少天|相差多少天|日期差|间隔多少天|how many days (?:elapsed|between)|days between/i.test(q) &&
        /只输出(?:整数|数字|数值)|仅输出(?:整数|数字|数值)|only (?:the )?(?:integer|number)/i.test(q) &&
        !/工作日|营业日|节假日|包含首尾|含首尾|inclusive|business days|weekdays|不含|排除|农历/i.test(q)) {
        const dates = matches(q, /(?<!\d)(\d{4})\s*(?:年|[-/])\s*(\d{1,2})\s*(?:月|[-/])\s*(\d{1,2})\s*(?:日)?(?!\d)/g);
        if (dates.length === 2) {
            const a = utcDay(+dates[0][1], +dates[0][2], +dates[0][3]);
            const b = utcDay(+dates[1][1], +dates[1][2], +dates[1][3]);
            if (a !== null && b !== null)
                return { answer: String(Math.abs(b - a)), method: "按公历 UTC 日期差计算（不计首日）" };
        }
    }
    // Sum only explicitly itemized, same-unit amounts, with an explicit item count and sum request.
    const material = /材料[:：]([\s\S]+?)(?:问题[:：]|$)/.exec(q);
    const itemCount = /([二两三四五六七八九十2-9])项(?:预算|费用|金额|支出|成本)?(?:合计|总计|总额|共计)/.exec(q);
    if (material && itemCount && /只计算总额|合计多少|总额是多少|求总和/.test(q) &&
        !/不含|排除|除了|折扣|税率|百分|已经包含|其中|重复|至少|最多|差额|[-−]\s*\d|负\d/.test(q)) {
        const count = Number(itemCount[1]) || { 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }[itemCount[1]];
        const items = matches(material[1], /(\d+(?:\.\d+)?)\s*(万元|亿元|元|美元|欧元|英镑)/g);
        if (items.length === count && items.every(m => m[2] === items[0][2]) && /输出数值和|输出金额|合计多少(?:万元|亿元|元|美元|欧元|英镑)/.test(q)) {
            const values = items.map(m => Number(m[1]));
            const result = values.reduce((a, b) => a + b, 0);
            if (Number.isFinite(result) && result < Number.MAX_SAFE_INTEGER)
                return { answer: String(Number(result.toPrecision(14))) + items[0][2], method: "同单位明细逐项求和" };
        }
    }
    return null;
}
exports.deriveExactAnswer = deriveExactAnswer;
/** Strip only an extra parenthetical currency conversion when a question asks for one monetary amount. */
function cleanSingleAmount(question, answer) {
    if (!/(?:what (?:was|is) the (?:total )?(?:funding |grant |investment )?amount|amount of funding|how much (?:funding|money|did)|资助金额|资金总额|拨款金额|多少钱|金额是多少)/i.test(question))
        return answer;
    if (/(?:同时|分别|比较|解释|换算|折合|列出|来源|explain|convert|equivalent|in both|compare|cite|provide (?:the )?source)/i.test(question))
        return answer;
    const candidate = answer.trim().replace(/^(?:the (?:total )?(?:funding |grant )?amount (?:was|is)|(?:总)?资助金额(?:为|是)?|金额(?:为|是)?)\s*[:：]?\s*/i, "");
    const match = /^((?:US\$|USD\s*|\$|€|£|¥|￥|人民币\s*)\s*\d[\d,.]*(?:\s*(?:million|billion|万|亿))?|\d[\d,.]*\s*(?:万元|亿元|美元|欧元|英镑|元))\s*[（(]([^()（）]+)[）)]\s*[。.]?$/i.exec(candidate);
    if (match && /\d/.test(match[2]) && /美元|人民币|万元|亿元|欧元|英镑|dollars|USD|million|billion|RMB|CNY|\$|€|£|¥/i.test(match[2]))
        return match[1].trim();
    if (candidate !== answer.trim() && /^(?:US\$|USD\s*|\$|€|£|¥|￥|人民币\s*)\s*\d[\d,.]*(?:\s*(?:million|billion|万|亿))?$/i.test(candidate))
        return candidate;
    return answer;
}
exports.cleanSingleAmount = cleanSingleAmount;
