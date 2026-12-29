"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculatorTool = exports.calculateExpression = void 0;
const answer_contract_1 = require("../answer-contract");
/** Bounded arithmetic grammar, no eval, functions, file or network access. */
function calculateExpression(input) {
    const date = /^days_between\(\s*["']?(\d{4}-\d{1,2}-\d{1,2})["']?\s*,\s*["']?(\d{4}-\d{1,2}-\d{1,2})["']?\s*\)$/i.exec(input.trim());
    if (date)
        return (0, answer_contract_1.dateDifference)(date[1], date[2]);
    const source = input.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\s+/g, "");
    if (!source || source.length > 500)
        throw new Error("表达式为空或过长");
    const tokens = source.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+\-*/^()%]/g) || [];
    if (tokens.join("") !== source || tokens.length > 200)
        throw new Error("表达式含不支持的符号");
    let pos = 0;
    let depth = 0;
    const take = (t) => tokens[pos] === t ? (++pos, true) : false;
    const finite = (v) => { if (!Number.isFinite(v))
        throw new Error("结果超出范围或除以零"); return v; };
    const atom = () => {
        if (++depth > 60)
            throw new Error("括号过深");
        let n;
        if (take("(")) {
            n = sum();
            if (!take(")"))
                throw new Error("缺少右括号");
        }
        else {
            const token = tokens[pos++];
            if (!token || !/^(?:\d|\.\d)/.test(token))
                throw new Error("缺少数字");
            n = finite(Number(token));
        }
        if (take("%"))
            n /= 100;
        depth--;
        return n;
    };
    const power = () => {
        const n = atom();
        if (take("^")) {
            const exponent = unary();
            if (Math.abs(exponent) > 300)
                throw new Error("指数超出范围");
            return finite(n ** exponent);
        }
        return n;
    };
    const unary = () => take("+") ? unary() : take("-") ? -unary() : power();
    const product = () => {
        let n = unary();
        for (;;) {
            if (take("*"))
                n = finite(n * unary());
            else if (take("/"))
                n = finite(n / unary());
            else
                return n;
        }
    };
    const sum = () => {
        let n = product();
        for (;;) {
            if (take("+"))
                n = finite(n + product());
            else if (take("-"))
                n = finite(n - product());
            else
                return n;
        }
    };
    const result = sum();
    if (pos !== tokens.length)
        throw new Error("无效表达式");
    return finite(result);
}
exports.calculateExpression = calculateExpression;
exports.calculatorTool = {
    name: "calculator",
    description: "计算纯数值表达式（+、-、*、/、^、括号、百分数如 5%）。输入不含单位的算式，结果由模型按题目附单位和精度。可用 days_between(YYYY-MM-DD,YYYY-MM-DD) 求公历日期差。不联网。",
    parameters: { expression: "必填：算术表达式，例如 (10+20)/3" },
    async run(args) {
        var _a;
        try {
            const n = calculateExpression(String((_a = args.expression) !== null && _a !== void 0 ? _a : ""));
            return { ok: true, content: String(n) };
        }
        catch (err) {
            return { ok: false, content: "", error: String(err.message || err) };
        }
    },
};
