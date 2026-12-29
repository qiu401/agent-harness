"use strict";
/**
 * Agent 决策层：解析大模型输出的决策 JSON
 *
 * 真实模型经常不守规矩：可能一次输出多个 JSON、包在 Markdown 代码块里、
 * 带尾逗号或中文引号。这里提供容错解析，并且只取"第一个完整的顶层对象"。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.stringifyDecision = exports.parseDecision = exports.tryParseDecisionJson = exports.extractAllJsonObjects = exports.extractFirstJsonObject = void 0;
/**
 * 扫描出第一个括号平衡的顶层 JSON 对象
 * 处理字符串内的 { } 与转义，避免 indexOf/lastIndexOf 截断多个对象的问题。
 */
function extractFirstJsonObject(text) {
    const start = text.indexOf("{");
    if (start === -1)
        return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text.charAt(i);
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (ch === "\\") {
                escaped = true;
            }
            else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === "{") {
            depth++;
            continue;
        }
        if (ch === "}") {
            depth--;
            if (depth === 0) {
                return text.slice(start, i + 1);
            }
        }
    }
    return null;
}
exports.extractFirstJsonObject = extractFirstJsonObject;
/** 扫描文本里所有顶层 JSON 对象（模型经常把 thought 和 action 拆成两个对象输出） */
function extractAllJsonObjects(text) {
    const results = [];
    let pos = 0;
    while (pos < text.length) {
        const rest = text.slice(pos);
        const first = extractFirstJsonObject(rest);
        if (!first)
            break;
        const at = rest.indexOf(first);
        results.push(first);
        pos += at + first.length;
        if (results.length > 8)
            break;
    }
    return results;
}
exports.extractAllJsonObjects = extractAllJsonObjects;
/** 常见格式瑕疵修复：去尾逗号、中文引号转英文、去控制字符 */
function repairJson(source) {
    return source
        .replace(/,\s*([}\]])/g, "$1")
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}
/** 解析单个 JSON 片段，失败返回 null */
function parseOneObject(source) {
    for (const attempt of [source, repairJson(source)]) {
        try {
            const parsed = JSON.parse(attempt);
            if (parsed && typeof parsed === "object")
                return parsed;
        }
        catch {
            // 尝试下一种修复方式
        }
    }
    return null;
}
/** 把一段文本解析成决策对象，失败返回 null */
function tryParseDecisionJson(text) {
    if (!text)
        return null;
    const objects = extractAllJsonObjects(text);
    if (objects.length === 0)
        return null;
    const parsedObjects = objects
        .map((obj) => parseOneObject(obj))
        .filter((obj) => obj !== null);
    // 1) 优先找带 action 的对象
    for (const parsed of parsedObjects) {
        const action = String(parsed.action || "").trim();
        if (!action)
            continue;
        // 如果这个对象没 thought，但前面的对象里有，就合并过来
        let thought = typeof parsed.thought === "string" ? parsed.thought : "";
        if (!thought) {
            const prev = parsedObjects.find((p) => typeof p.thought === "string" && p.thought);
            thought = prev ? String(prev.thought) : "";
        }
        return {
            thought: thought,
            action: action,
            tool: typeof parsed.tool === "string" ? parsed.tool : undefined,
            args: parsed.args && typeof parsed.args === "object" ? parsed.args : undefined,
            answer: typeof parsed.answer === "string" ? parsed.answer : undefined,
        };
    }
    // 2) 没有 action，但有 answer：当成最终答案，避免白丢一次调用
    for (const parsed of parsedObjects) {
        const answer = typeof parsed.answer === "string" ? parsed.answer.trim() : "";
        if (answer.length >= 30) {
            return {
                thought: typeof parsed.thought === "string" ? parsed.thought : "",
                action: "final",
                answer: answer,
            };
        }
    }
    // 3) 模型偶尔只输出工具参数的裸 JSON（例如 {"query":"...","limit":10}），
    //    直接按参数结构补成对应工具调用，避免再浪费一轮格式纠正还跑不完。
    for (const parsed of parsedObjects) {
        const thought = typeof parsed.thought === "string" ? parsed.thought : "";
        const query = typeof parsed.query === "string" ? parsed.query.trim() : "";
        if (query) {
            return {
                thought,
                action: "tool",
                tool: "web_search",
                args: { ...parsed },
            };
        }
        const url = typeof parsed.url === "string" ? parsed.url.trim() : "";
        if (url) {
            return {
                thought,
                action: "tool",
                tool: "web_fetch",
                args: { ...parsed },
            };
        }
    }
    return null;
}
exports.tryParseDecisionJson = tryParseDecisionJson;
/** 对外统一入口：解析模型回复，失败时带上原因 */
function parseDecision(raw) {
    const decision = tryParseDecisionJson(raw);
    if (!decision) {
        return {
            decision: null,
            reason: "模型输出不是合法的单个决策 JSON（应输出一个含 action 字段的 JSON 对象）",
            raw: raw,
        };
    }
    if (decision.action === "tool") {
        if (!decision.tool) {
            return { decision: null, reason: "决策 action=tool 但缺少 tool 字段", raw: raw };
        }
        if (decision.args === undefined) {
            decision.args = {};
        }
    }
    if (decision.action === "final" && !decision.answer) {
        return { decision: null, reason: "决策 action=final 但缺少 answer 字段", raw: raw };
    }
    return { decision: decision, raw: raw };
}
exports.parseDecision = parseDecision;
/** 决策对象序列化回 JSON 字符串，写回会话历史用 */
function stringifyDecision(decision) {
    return JSON.stringify({
        thought: decision.thought || "",
        action: decision.action,
        tool: decision.tool,
        args: decision.args,
        answer: decision.answer,
    });
}
exports.stringifyDecision = stringifyDecision;
