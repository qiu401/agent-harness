"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.describeImageWithVlm = exports.formatVlmBlock = exports.isVlmConfigured = exports.resolveVlmConfig = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../proxy");
const network_audit_1 = require("../network-audit");
function cleanBaseUrl(raw) {
    return String(raw || "").trim().replace(/\/+$/, "");
}
function resolveVlmConfig() {
    const env = process.env;
    const ollamaModel = String(env.OLLAMA_VISION_MODEL || "").trim();
    const model = String(env.VISION_MODEL || ollamaModel || "").trim();
    if (!model)
        return null;
    let baseUrl = cleanBaseUrl(env.VISION_BASE_URL || "");
    let apiKey = String(env.VISION_API_KEY || "").trim();
    if (!baseUrl && ollamaModel) {
        const host = cleanBaseUrl(env.OLLAMA_HOST || "http://127.0.0.1:11434");
        baseUrl = host + "/v1";
        apiKey = "";
    }
    if (!baseUrl && env.VISION_REUSE_LLM === "1") {
        baseUrl = cleanBaseUrl(env.LLM_BASE_URL || "");
        if (!apiKey)
            apiKey = String(env.LLM_API_KEY || "").trim();
    }
    if (!baseUrl)
        return null;
    const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl);
    if (!apiKey && !isLocal)
        return null;
    return { baseUrl, apiKey, model };
}
exports.resolveVlmConfig = resolveVlmConfig;
function isVlmConfigured() {
    return resolveVlmConfig() !== null;
}
exports.isVlmConfigured = isVlmConfigured;
function vlmEndpoint(baseUrl) {
    return /\/chat\/completions$/i.test(baseUrl) ? baseUrl : baseUrl + "/chat/completions";
}
function contentToText(content) {
    if (typeof content === "string")
        return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
            if (typeof part === "string")
                return part;
            if (part && typeof part.text === "string")
                return part.text;
            return "";
        })
            .join("\n");
    }
    return "";
}
function extractJsonObject(text) {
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
function asTextList(value) {
    if (Array.isArray(value))
        return value.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 8);
    if (typeof value === "string" && value.trim())
        return [value.trim()];
    return [];
}
function formatVlmBlock(data, fallbackText) {
    if (!data || typeof data !== "object") {
        const raw = String(fallbackText || "").trim();
        if (!raw)
            return "";
        return "【图片视觉识别（VLM 原始描述，仅供参考，需用检索交叉验证）】\n" + raw.slice(0, 1200);
    }
    const caption = String(data.caption || data.description || "").trim();
    const visibleText = String(data.visible_text || data.ocr_text || "").trim();
    const entities = asTextList(data.landmarks_or_entities || data.entities || data.landmark_guess);
    const location = String(data.location_guess || data.location || "").trim();
    const confidence = String(data.confidence || "").trim();
    const queries = asTextList(data.search_queries || data.suggested_queries);
    const uncertainties = String(data.uncertainties || data.notes || "").trim();
    const lines = ["【图片视觉识别（VLM，仅供参考，必须用检索交叉验证，不能直接当最终答案）】"];
    if (caption)
        lines.push("图片描述：" + caption);
    if (visibleText)
        lines.push("图中文字：" + visibleText);
    if (entities.length)
        lines.push("可能实体/地标：" + entities.join("；"));
    if (location)
        lines.push("可能地点：" + location);
    if (confidence)
        lines.push("识别置信度：" + confidence);
    if (queries.length)
        lines.push("建议检索词：" + queries.join("；"));
    if (uncertainties)
        lines.push("不确定之处：" + uncertainties);
    return lines.length > 1 ? lines.join("\n") : "";
}
exports.formatVlmBlock = formatVlmBlock;
/**
 * 调用视觉模型识别单张图片；失败/未配置返回空串，不阻塞主流程。
 */
async function describeImageWithVlm(attachment, question) {
    var _a, _b, _c;
    const cfg = resolveVlmConfig();
    if (!cfg || !attachment || !attachment.dataUrl)
        return "";
    const endpoint = vlmEndpoint(cfg.baseUrl);
    const proxyAgent = (0, proxy_1.proxyAgentForUrl)(endpoint, "vision-vlm");
    const started = Date.now();
    const timeoutMs = Math.max(5000, Math.min(Number(process.env.VISION_TIMEOUT_MS) || 30000, 60000));
    const systemPrompt = "You are the visual front-end of a web-search benchmark agent. Inspect the attached image carefully and extract concrete, verifiable visual evidence. " +
        "Describe what the image shows (architecture, landmarks, signs, logos, people, objects, surroundings). Read all visible text. " +
        "If it is a building or landmark, identify the most likely specific name if justified by visible clues; do not invent facts. " +
        "Return ONLY one JSON object with keys: " +
        '"caption" (short factual description), "visible_text" (all readable text, or empty), ' +
        '"landmarks_or_entities" (array of likely specific names/entities, may be empty), "location_guess" (city/country if supported, else empty), ' +
        '"confidence" ("high"|"medium"|"low"), "search_queries" (array of 1-4 concise web search queries that would verify the image), ' +
        '"uncertainties" (what cannot be confirmed from the image). No markdown, no extra commentary.';
    const userText = "Question context (do not answer it, only help identify the image):\n" +
        String(question || "").trim().slice(0, 900) +
        "\n\nLook at the image and return the required JSON.";
    try {
        const res = await (0, node_fetch_1.default)(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(cfg.apiKey ? { Authorization: "Bearer " + cfg.apiKey } : {}),
            },
            body: JSON.stringify({
                model: cfg.model,
                temperature: 0,
                max_tokens: Number(process.env.VISION_MAX_TOKENS) || 600,
                messages: [
                    { role: "system", content: systemPrompt },
                    {
                        role: "user",
                        content: [
                            { type: "text", text: userText },
                            { type: "image_url", image_url: { url: attachment.dataUrl } },
                        ],
                    },
                ],
                stream: false,
            }),
            agent: proxyAgent,
            timeout: timeoutMs,
        });
        (0, network_audit_1.recordNetworkAudit)("vision-vlm", {
            url: endpoint,
            method: "POST",
            status: res.status,
            ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
            durationMs: Date.now() - started,
        });
        const raw = await res.text();
        if (!res.ok)
            return "";
        let json = null;
        try {
            json = JSON.parse(raw);
        }
        catch {
            return "";
        }
        const content = contentToText((_c = (_b = (_a = json === null || json === void 0 ? void 0 : json.choices) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.message) === null || _c === void 0 ? void 0 : _c.content);
        if (!content.trim())
            return "";
        const parsed = extractJsonObject(content);
        return formatVlmBlock(parsed, parsed ? "" : content);
    }
    catch (err) {
        (0, network_audit_1.recordNetworkAudit)("vision-vlm", {
            url: endpoint,
            method: "POST",
            ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
            durationMs: Date.now() - started,
            ...(0, network_audit_1.auditError)(err),
            note: "vision vlm failed",
        });
        return "";
    }
}
exports.describeImageWithVlm = describeImageWithVlm;
