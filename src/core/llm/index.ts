import fs from "fs";
import fetch from "node-fetch";
import { proxyAgentForUrl } from "../proxy";
import { ChatMessage, ChatRole } from "../session";

function debugLlmError(err: any, targetUrl: string) {
  try {
    const record = {
      at: new Date().toISOString(),
      message: String((err && err.message) || err),
      code: err && err.code ? String(err.code) : "",
      stack: String((err && err.stack) || "").slice(0, 600),
      targetHost: (() => {
        try {
          return new URL(targetUrl).hostname;
        } catch {
          return "";
        }
      })(),
      proxy: {
        https: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
        http: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
        noProxy: Boolean(process.env.NO_PROXY || process.env.no_proxy),
      },
      caEnv: {
        NODE_EXTRA_CA_CERTS: Boolean(process.env.NODE_EXTRA_CA_CERTS),
        SSL_CERT_FILE: Boolean(process.env.SSL_CERT_FILE),
        REQUESTS_CA_BUNDLE: Boolean(process.env.REQUESTS_CA_BUNDLE),
        CURL_CA_BUNDLE: Boolean(process.env.CURL_CA_BUNDLE),
      },
    };
    const debugPath = (process.env.TEMP || process.env.TMP || ".") + "/hb-llm-error.jsonl";
    fs.appendFileSync(debugPath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    /* 调试留档失败不影响主流程 */
  }
}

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
  // 网关偶发的 5xx、超时和空响应都靠重试兜住，不要让一次抖动毁掉整道题
  const maxAttempts = 3;
  let lastErr: any = null;
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      return await chatCompletionOnce(messages, config, options);
    } catch (err: any) {
      lastErr = err;
      const msg = String((err && err.message) || err);
      const retryable =
        /HTTP 5\d\d/.test(msg) ||
        /内容为空/.test(msg) ||
        /DSML|工具调用标记/.test(msg) ||
        /请求失败|fetch failed|timeout|socket|ECONNRESET|ETIMEDOUT/i.test(msg);
      if (!retryable || i === maxAttempts) {
        debugLlmError(err, process.env.LLM_BASE_URL || "");
        throw err;
      }
      await new Promise((r) => setTimeout(r, 800 * i));
    }
  }
  throw lastErr;
}

async function chatCompletionOnce(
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

  const endpointUrl = endpoint(cfg.baseUrl);
  const proxyAgent = proxyAgentForUrl(endpointUrl);
  const send = async (useJsonMode: boolean) => {
    const res = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + cfg.apiKey,
      },
      body: JSON.stringify(
        useJsonMode
          ? {
              ...(cfg.model ? { model: cfg.model } : {}),
              messages,
              temperature: cfg.temperature,
              stream: false,
              response_format: { type: "json_object" },
            }
          : {
              ...(cfg.model ? { model: cfg.model } : {}),
              messages,
              temperature: cfg.temperature,
              stream: false,
            }
      ),
      agent: proxyAgent,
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
  // DeepSeek 偶尔会把原生工具调用标记（＜｜DSML｜...＞）当正文吐出来，这种内容不能当答案用
  if (/DSML|＜｜/.test(content) && !/"action"\s*:/.test(content)) {
    throw new Error("DSML 工具调用标记混进了正文");
  }
  return content;
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface NativeToolCompletion {
  content: string;
  toolCalls: NativeToolCall[];
  /** 思考模式（如 deepseek-reasoner）返回的推理内容，后续工具回合必须原样回传 */
  reasoningContent?: string;
}

/** 使用 OpenAI 原生 tool_calls 请求；平台网关需要据此记录一次模型发起的工具调用。 */
export async function chatCompletionTool(
  messages: ChatMessage[],
  tools: any[],
  config?: Partial<LlmConfig>
): Promise<NativeToolCompletion> {
  const base = loadLlmConfig();
  const cfg: LlmConfig = { ...base, ...config };
  const endpointUrl = endpoint(cfg.baseUrl);
  const proxyAgent = proxyAgentForUrl(endpointUrl);

  const body: Record<string, unknown> = {
    model: cfg.model,
    messages,
    temperature: cfg.temperature,
    stream: false,
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const res = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + cfg.apiKey,
    },
    body: JSON.stringify(body),
    agent: proxyAgent,
    timeout: 60000,
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error("大模型工具调用返回 HTTP " + res.status + "：" + detail);
  }

  const data = (await res.json()) as ChatCompletionResponse & {
    choices?: Array<{ message?: { content?: string; tool_calls?: any[]; reasoning_content?: string } }>;
  };
  const message: any = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
  const toolCalls: NativeToolCall[] = (message.tool_calls || []).map((tc: any) => {
    let args: Record<string, any> = {};
    try {
      args = tc.function && tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      args = { raw: (tc.function && tc.function.arguments) || "" };
    }
    return {
      id: tc.id || "",
      name: (tc.function && tc.function.name) || "",
      arguments: args,
    };
  });

  return {
    content: message.content || "",
    toolCalls,
    reasoningContent: typeof message.reasoning_content === "string" ? message.reasoning_content : undefined,
  };
}

/** 构造系统提示词：注入当前日期、工具清单与决策协议 */
/**
 * 评测模式（bench）专用系统提示词。
 * 与终端聊天最大的区别：答案会被机器判分，所以必须"先给事实、少给修辞、不附链接清单"，
 * 并且不能因为怕出错就退回"无法确认"。
 */
function buildBenchSystemPrompt(toolsDescription: string): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    "你是联网检索智能体。请使用可用工具检索并阅读网页，信息足够后直接在最终消息中给出答案，不要输出 JSON 决策对象；工具调用遵循原生 function calling 协议。",
    "当前日期：" + today + "。涉及“最新 / 最近 / 今年”等表述时，以该日期为基准。",
    "",
    "## 可用工具",
    toolsDescription,
    "",
    "## 检索原则",
    "1. 先用题目里的关键词原样检索；结果明显跑偏时，改用来源原文中出现过的专有名词再试，不要拆成泛词。",
    "2. 长中文查询（人名/昵称 + 多个限定词）若返回单字百科等明显无关结果，缩短为 2-6 字的核心实体，或加引号/换英文再试。",
    "3. 摘要信息不足或需要核实原文时，用 web_fetch 打开最权威的 1-2 个来源页面读正文；原始文件、官方页面通常比新闻转述更可靠。",
    "4. 官网栏目、通知公告、榜单列表类问题：先打开官网找到对应栏目列表页；列表页分页很多时，直接给 web_fetch 传 date_range（如 2024-08-01~2024-09-30），工具会自动探测分页、翻页并返回该区间内的条目数与列表，不要靠手翻几十页。",
    "5. 学术论文、作者、期刊类问题：除了普通网页搜索，可用公开学术接口配合 web_fetch 查询，例如 OpenAlex（https://api.openalex.org/works?search=关键词）或 Crossref（https://api.crossref.org/works?query=关键词），再用找到的标题/DOI 回查中文页面确认作者中文名。",
    "6. 社交平台（知乎、微博、抖音、YouTube 等）的主页/榜单内容常拦截普通抓取：先用“精确昵称/频道名 + site:平台域名”检索，不要直接猜拼音个人主页；若主页 403/502，优先查看搜索结果索引到的回答标题、视频标题、简介摘要或第三方资料页。web_fetch 对 403 会自动尝试网页存档或公共阅读器，不要在同一网址反复重试。",
    "7. 遇到访问受限或请求失败时，调整一次参数或换一个官方入口再试；仍失败就换别的来源。",
    "8. 工具调用保持精简，信息足够后立即作答，不要为了多搜而多搜。",
    "",
    "## 答案要求",
    "- 第一行只写题目要的事实本身，简洁明确，不加解释和引导语；题目问多个要素时，按题目顺序用分号分隔。",
    "- 写法以题目指定的要素、单位、大小写和名称为准，不要自行换算、扩写或追加括注。",
    "- 第二行起可写简要依据，整体 5 行以内；不要附“参考来源 / 链接列表”。",
    "- 纯文本输出，不使用 Markdown 语法。",
    "- 依据可靠来源作答，不要编造；确实无法从检索结果或网页中得到答案时，如实说明情况，不要把估算包装成确定事实。",
  ].join("\n");
}

export function buildSystemPrompt(toolsDescription: string, profile?: string): string {
  if (profile === "bench") return buildBenchSystemPrompt(toolsDescription);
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
    "7. 官网栏目、通知公告、榜单列表等需要按日期筛选/统计的问题：先用 web_search 或官网找到对应栏目列表页；如果列表分页较多，直接给 web_fetch 传 date_range 参数（如 2024-08-01~2024-09-30），工具会自动探测分页规律、翻页筛选并返回区间内条数和条目列表，不要手工逐页翻。",
    "8. 同一类工具最多调用 3-4 次，信息够用就立刻给答案，不要反复抓同一站点。",
    "9. 用户想看图片（“给我图”“找张图”“长什么样”“角色图片”）时，必须调用 image_search，它会直接把图显示在终端；不要用 web_search 搜索图文网页再把链接丢给用户，也不要试图从百科页面里扒图片地址。",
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
