import fetch from "node-fetch";
import { proxyAgentForUrl } from "../proxy";
import { recordNetworkAudit, auditError, describeProxyAgent } from "../network-audit";
import { ImageAttachment } from "./ocr";

/**
 * 独立视觉模型（VLM）前端：把图片直接交给多模态模型识别，
 * 让纯文本主模型也能拿到“建筑/人物/物体/招牌/地标候选”等视觉线索。
 *
 * 兼容 OpenAI Chat Completions 协议，配置方式（.env）：
 *   VISION_BASE_URL=https://.../v1
 *   VISION_API_KEY=...
 *   VISION_MODEL=qwen-vl-plus
 * 也支持本机 Ollama：
 *   OLLAMA_VISION_MODEL=qwen2.5vl:3b
 *   OLLAMA_HOST=http://127.0.0.1:11434
 * 或显式复用主模型（仅当主模型本身支持视觉）：
 *   VISION_REUSE_LLM=1
 *   VISION_MODEL=...
 */

export interface VlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function cleanBaseUrl(raw: string): string {
  return String(raw || "").trim().replace(/\/+$/, "");
}

export function resolveVlmConfig(): VlmConfig | null {
  const env = process.env;
  const ollamaModel = String(env.OLLAMA_VISION_MODEL || "").trim();
  const model = String(env.VISION_MODEL || ollamaModel || "").trim();
  if (!model) return null;

  let baseUrl = cleanBaseUrl(env.VISION_BASE_URL || "");
  let apiKey = String(env.VISION_API_KEY || "").trim();

  if (!baseUrl && ollamaModel) {
    const host = cleanBaseUrl(env.OLLAMA_HOST || "http://127.0.0.1:11434");
    baseUrl = host + "/v1";
    apiKey = "";
  }

  if (!baseUrl && env.VISION_REUSE_LLM === "1") {
    baseUrl = cleanBaseUrl(env.LLM_BASE_URL || "");
    if (!apiKey) apiKey = String(env.LLM_API_KEY || "").trim();
  }

  if (!baseUrl) return null;
  const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl);
  if (!apiKey && !isLocal) return null;
  return { baseUrl, apiKey, model };
}

export function isVlmConfigured(): boolean {
  return resolveVlmConfig() !== null;
}

function vlmEndpoint(baseUrl: string): string {
  return /\/chat\/completions$/i.test(baseUrl) ? baseUrl : baseUrl + "/chat/completions";
}

function contentToText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        return "";
      })
      .join("\n");
  }
  return "";
}

function extractJsonObject(text: string): any | null {
  const cleaned = String(text || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function asTextList(value: any): string[] {
  if (Array.isArray(value)) return value.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 8);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

export function formatVlmBlock(data: any, fallbackText?: string): string {
  if (!data || typeof data !== "object") {
    const raw = String(fallbackText || "").trim();
    if (!raw) return "";
    return "【图片视觉识别（VLM 原始描述，仅供参考，需用检索交叉验证）】\n" + raw.slice(0, 1200);
  }
  const caption = String(data.caption || data.description || "").trim();
  const visibleText = String(data.visible_text || data.ocr_text || "").trim();
  const entities = asTextList(data.landmarks_or_entities || data.entities || data.landmark_guess);
  const location = String(data.location_guess || data.location || "").trim();
  const confidence = String(data.confidence || "").trim();
  const queries = asTextList(data.search_queries || data.suggested_queries);
  const uncertainties = String(data.uncertainties || data.notes || "").trim();
  const lines: string[] = ["【图片视觉识别（VLM，仅供参考，必须用检索交叉验证，不能直接当最终答案）】"];
  if (caption) lines.push("图片描述：" + caption);
  if (visibleText) lines.push("图中文字：" + visibleText);
  if (entities.length) lines.push("可能实体/地标：" + entities.join("；"));
  if (location) lines.push("可能地点：" + location);
  if (confidence) lines.push("识别置信度：" + confidence);
  if (queries.length) lines.push("建议检索词：" + queries.join("；"));
  if (uncertainties) lines.push("不确定之处：" + uncertainties);
  return lines.length > 1 ? lines.join("\n") : "";
}

/**
 * 调用视觉模型识别单张图片；失败/未配置返回空串，不阻塞主流程。
 */
export async function describeImageWithVlm(attachment: ImageAttachment, question?: string): Promise<string> {
  const cfg = resolveVlmConfig();
  if (!cfg || !attachment || !attachment.dataUrl) return "";
  const endpoint = vlmEndpoint(cfg.baseUrl);
  const proxyAgent = proxyAgentForUrl(endpoint, "vision-vlm");
  const started = Date.now();
  const timeoutMs = Math.max(5000, Math.min(Number(process.env.VISION_TIMEOUT_MS) || 30000, 60000));

  const systemPrompt =
    "You are the visual front-end of a web-search benchmark agent. Inspect the attached image carefully and extract concrete, verifiable visual evidence. " +
    "Describe what the image shows (architecture, landmarks, signs, logos, people, objects, surroundings). Read all visible text. " +
    "If it is a building or landmark, identify the most likely specific name if justified by visible clues; do not invent facts. " +
    "Return ONLY one JSON object with keys: " +
    '"caption" (short factual description), "visible_text" (all readable text, or empty), ' +
    '"landmarks_or_entities" (array of likely specific names/entities, may be empty), "location_guess" (city/country if supported, else empty), ' +
    '"confidence" ("high"|"medium"|"low"), "search_queries" (array of 1-4 concise web search queries that would verify the image), ' +
    '"uncertainties" (what cannot be confirmed from the image). No markdown, no extra commentary.';
  const userText =
    "Question context (do not answer it, only help identify the image):\n" +
    String(question || "").trim().slice(0, 900) +
    "\n\nLook at the image and return the required JSON.";

  try {
    const res = await fetch(endpoint, {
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
    recordNetworkAudit("vision-vlm", {
      url: endpoint,
      method: "POST",
      status: res.status,
      ...describeProxyAgent(proxyAgent),
      durationMs: Date.now() - started,
    });
    const raw = await res.text();
    if (!res.ok) return "";
    let json: any = null;
    try {
      json = JSON.parse(raw);
    } catch {
      return "";
    }
    const content = contentToText(json?.choices?.[0]?.message?.content);
    if (!content.trim()) return "";
    const parsed = extractJsonObject(content);
    return formatVlmBlock(parsed, parsed ? "" : content);
  } catch (err: any) {
    recordNetworkAudit("vision-vlm", {
      url: endpoint,
      method: "POST",
      ...describeProxyAgent(proxyAgent),
      durationMs: Date.now() - started,
      ...auditError(err),
      note: "vision vlm failed",
    });
    return "";
  }
}