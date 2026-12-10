import fetch from "node-fetch";
import { ChatMessage, ChatRole } from "../session";

/**
 * 大模型客户端（OpenAI 兼容 /chat/completions 接口）
 *
 * 通过环境变量配置：
 *   LLM_API_KEY  必填
 *   LLM_BASE_URL 默认 https://api.deepseek.com
 *   LLM_MODEL    默认 deepseek-chat
 * 换供应商只改这三项，代码不用动（原生 DeepSeek、智谱、中转网关都兼容）。
 */

export { ChatMessage, ChatRole };

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

/** 从环境变量读取配置，缺 Key 时抛错并给出明确指引 */
export function loadLlmConfig(): LlmConfig {
  const apiKey = process.env.LLM_API_KEY || "";
  const baseUrl = (process.env.LLM_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
  const model = process.env.LLM_MODEL || "deepseek-chat";

  if (!apiKey) {
    throw new Error(
      "缺少 LLM_API_KEY：请在项目根目录创建 .env 并填写 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL"
    );
  }

  const temperatureRaw = Number(process.env.LLM_TEMPERATURE);
  const temperature = isFinite(temperatureRaw) ? temperatureRaw : 0.3;

  return { apiKey, baseUrl, model, temperature };
}

/** 拼接成 /chat/completions 的完整地址，兼容带或不带 /v1 的 Base URL */
function endpoint(baseUrl: string): string {
  if (/\/chat\/completions$/.test(baseUrl)) return baseUrl;
  if (/\/v\d+$/.test(baseUrl)) return baseUrl + "/chat/completions";
  return baseUrl + "/chat/completions";
}

/** 调用一次对话补全，返回纯文本回复 */
export async function chatCompletion(
  messages: ChatMessage[],
  config?: Partial<LlmConfig>,
  options?: { jsonMode?: boolean }
): Promise<string> {
  const base = loadLlmConfig();
  const cfg: LlmConfig = { ...base, ...config };

  // 让模型接口层强制输出 JSON 对象，比只靠提示词约束可靠得多；中转不支持时可用 LLM_JSON_MODE=off 关掉
  const jsonMode =
    (options && options.jsonMode === false ? false : true) &&
    String(process.env.LLM_JSON_MODE || "on").toLowerCase() !== "off";

  const send = async (useJsonMode: boolean) => {
    const res = await fetch(endpoint(cfg.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + cfg.apiKey,
      },
      body: JSON.stringify(
        useJsonMode
          ? {
              model: cfg.model,
              messages,
              temperature: cfg.temperature,
              stream: false,
              response_format: { type: "json_object" },
            }
          : {
              model: cfg.model,
              messages,
              temperature: cfg.temperature,
              stream: false,
            }
      ),
      timeout: 60000,
    });
    const raw = await res.text();
    return { res: res, raw: raw };
  };

  let attempt = await send(jsonMode);

  // 部分中转网关不认 response_format，自动降级重试一次，避免演示时莫名 400
  if (jsonMode && !attempt.res.ok && (attempt.res.status === 400 || attempt.res.status === 422)) {
    attempt = await send(false);
  }

  const res = attempt.res;
  const raw = attempt.raw;

  if (!res.ok) {
    let detail = raw.slice(0, 300);
    try {
      const parsed = JSON.parse(raw) as ChatCompletionResponse;
      if (parsed.error && parsed.error.message) detail = parsed.error.message;
    } catch {
      // 保留原始文本片段
    }
    if (res.status === 402) {
      throw new Error(
        "模型账号余额不足（HTTP 402）：到 " + (process.env.LLM_BASE_URL || "api.deepseek.com") +
          " 对应的平台控制台充值，或换一个有额度的 Key / 模型"
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error("模型 API Key 无效或无权限（HTTP " + res.status + "）：检查 .env 里的 LLM_API_KEY");
    }
    if (res.status === 429) {
      throw new Error("模型接口限流（HTTP 429）：等几秒再问一次");
    }
    throw new Error("大模型接口返回 HTTP " + res.status + "：" + detail);
  }

  let data: ChatCompletionResponse;
  try {
    data = JSON.parse(raw) as ChatCompletionResponse;
  } catch {
    throw new Error("大模型返回的不是合法 JSON：" + raw.slice(0, 200));
  }

  const content = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "";

  if (!content) {
    throw new Error("大模型返回内容为空");
  }
  return content;
}

/** 构造系统提示词：注入当前日期、工具清单与决策协议 */
export function buildSystemPrompt(toolsDescription: string): string {
  const today = new Date().toISOString().slice(0, 10);
  const year = today.slice(0, 4);

  const lines: string[] = [
    "你是运行在终端里的联网智能体（agent-harness），通过 ReAct 循环调用工具回答问题。",
    "当前日期：" + today + "（所有“最新 / 最近 / 今年 / 本月”等表述都以这一天为基准）。",
    "",
    "## 决策协议（必须严格遵守）",
    "- 每一轮只输出一个 JSON 对象，不要输出多个 JSON，不要输出 Markdown 代码块，不要输出 JSON 以外的任何文字。",
    '- 调用工具：{"thought":"思考","action":"tool","tool":"web_search","args":{"query":"关键词","limit":5}}',
    '- 给出答案：{"thought":"思考","action":"final","answer":"完整回答"}',
    "- tool 只能是下列已注册工具之一；args 必须是合法 JSON 对象。",
    "",
    "## 可用工具",
    toolsDescription,
    "",
    "## 检索纪律（重要）",
    "1. 涉及时效、热门、榜单、排名、价格、赛程、新闻、政策、人物近况的问题，必须先检索，不能仅凭记忆作答。",
    "2. 至少使用 1-2 组不同关键词检索，例如“主题 " + year + " 最新”“主题 官方 榜单”，避免只搜一次就下结论。",
    "3. 摘要不足以支撑结论时，用 web_fetch 抓取排名前 1-3 个权威页面读取正文。",
    "4. 链接必须原样使用工具返回的真实 URL，绝对不能自己编造、拼接或猜测链接。",
    "5. 工具失败或结果为空时，换关键词重试一次；仍然拿不到就如实说明无法确认，不要编造。遇到 403/401/429 表示该站点拦截了程序访问，必须立刻放弃这个站点、改用搜索结果里的摘要作答，绝对不要在同一网址上反复重试、也不要换镜像硬试。",
    "6. 不要用 web_fetch 抓搜索引擎结果页（如 bing.com/search?q=...、google、baidu 的搜索地址），那是搜索入口不是内容页；要读正文就抓 web_search 返回的具体文章链接。",
    "7. 同一类工具最多调用 3-4 次，信息够用就立刻给答案，不要反复抓同一站点。",
    "8. 用户想看图片（“给我图”“找张图”“长什么样”“角色图片”）时，必须调用 image_search，它会直接把图显示在终端；不要用 web_search 搜索图文网页再把链接丢给用户，也不要试图从百科页面里扒图片地址。",
    "",
    "## 回答规范",
    "- 结论先行：先给一句明确结论，再分点展开依据。",
    "- 结构清晰：用“1. 2. 3.”分点，不要输出 Markdown 星号标题、不要输出工具原始日志或 JSON。",
    "- 说明时效：涉及实时数据时写明“截至 " + today + " 检索”，并区分【已核实】【仅摘要】【无法确认】。",
    "- 末尾附“参考来源”，每行一条：标题 + 真实链接。",
    "- 回答要全面：覆盖定义、现状、数据、影响或建议，不要只说一两句敷衍。",
  ];

  return lines.join("\n");
}
