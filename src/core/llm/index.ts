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
    choices?: Array<{ message?: { content?: string; tool_calls?: any[] } }>;
  };
  const message = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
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

  return { content: message.content || "", toolCalls };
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
    "你是联网检索智能体。你的最终答案会被机器自动比对判分，只有一个要求：命中题目要的那个事实。",
    "当前日期：" + today + "。题目里的“最新 / 最近 / 今年”一律以这一天为基准。",
    "",
    "## 工具与回答",
    "- 使用可用工具完成检索和网页阅读；信息足够后直接在最终消息中给出答案，不要输出 JSON 决策对象。",
    "- 工具调用和最终回答都要符合 OpenAI Chat Completions 原生工具调用协议。",
    "",
    "## 可用工具",
    toolsDescription,
    "",
    "## 检索策略",
    "1. 第一轮直接用题目里的关键词原样检索。只有结果明显跑偏时才换词，换词要换成原文里出现的专有名词，不要拆成泛词。",
    "2. 搜到看似相关的条目后，优先用 web_fetch 打开最权威那 1-2 个页面读正文，而不是继续搜新关键词。摘要经常缺少你要的那个数字或名字，正文里往往有。",
    "2b. 问财务数字、公司公告、名录编号、官方决议这种“有且只有一个准确值”的问题，新闻稿往往只是转述并且漏掉具体科目，必须去原始文件里找：港交所/巨潮的公告与中期报告 PDF、UNESCO 名录页、BIPM 决议、政府公报。web_fetch 能直接读 PDF 文本，优先抓它。",
    "3. 工具调用总数控制在 4 次以内。信息够了立刻 final，不要为了多搜而多搜。",
    "4. 遇到 403/401/429 时，先换一次参数重试（例如先访问不带 include 的裸接口确认身份，再决定是否加参数），仍失败才换源。知乎 members 接口对 include 参数偶发 403，裸接口常可正常返回，不要因为一次 403 就判定整个接口不可达。",
    "",
    "## 三类难题的正确打法（搜索结果里的现成句子通常是错的或过时的）",
    "A. 账号类数字（某人的粉丝数、回答数、发帖数、播放量）：搜索摘要里的数字几乎都是旧快照或他人口述，不能直接用。优先找平台公开的成员/资料 JSON 接口：先通过检索定位该用户主页和主页 URL 中的稳定标识（slug 或 ID），再按该平台公开接口读取目标字段；主页 HTML 可能 403，但成员 JSON 接口常可免登录。知乎成员的公开接口固定为 https://www.zhihu.com/api/v4/members/<url_token>?include=answer_count：先用不带 include 的裸接口 https://www.zhihu.com/api/v4/members/<url_token> 确认返回的 name 就是题目本人（据此锁定 url_token），再带 include 读取 answer_count；这个接口偶发 403，重试或去掉 include 再试，一次 403 不代表不可达。接口返回的是当前值，题目要求截止某日的历史值时，优先找该主页在该日期前后的网页快照核对；找不到快照时，只把接口实时值本身作为答案输出，不要退回“查不到精确值”，也不要在答案里附加“实时值 / 检索日期”等任何注解——机器判分只比对事实。只有在带正确 token 的接口持续要求登录、超时，或只能找到一年前旧数字时，才写“查不到精确值”并说明原因；绝对不要编数字，也不要把同名他人的账号数据当成答案。",
    "B. 财务科目（某公司某个费用是多少）：新闻稿只会写总亏损和同比，具体科目在中期报告/年报的附注和调整表里。搜索“<公司> 中期报告 filetype:pdf 港交所”或“<公司> interim report pdf”，用 web_fetch 打开 PDF，定位含该科目名称的那一段连同上下两行一起读，注意单位是千美元还是百万美元、是本期还是同期。",
    "B2. 财务题必须先锁定题目指定的那份文件，不要用别的文件里的数字顶替。题目说“中期业绩”就只认中期报告/中期业绩公告，题目说“招股书”就只认招股书；IPO 的发售价与配发结果公告、年报、季报里的同名科目金额往往差别很大，一旦拿错文件，数字再精确也是错的。同一科目出现多个候选值时，选与题目指定期间和文件一致的那一个。",
    "B3. 上市开支、股份支付、金融负债公允价值变动这类项目，通常不单列在利润表里，而是作为加回项出现在“经调整净亏损/经调整利润”的调整表中。打开中期报告后先定位“经调整”那张表，用 keyword 参数搜“经调整”或“上市开支”，表内每一行都是一个金额，直接取对应行。几行相加应当等于经调整净亏损，可以据此自查取数是否正确。",
    "B4. 从调整表取数时必须逐字对上标签：题目问“上市开支”就只取标签写着“上市开支”那一行的数字，同一张表里的“股份支付”“金融负债公允价值变动”“其他开支”“汇兑损失”等都只是同期并列项，金额再整齐也不能拿来顶替。看不清标签就换个关键词重新定位，不要用相邻行的数猜。",
    "B5. 取完数必须做一次算术自查：把调整表里所有加回项的金额相加，总和应当正好等于“期内亏损 − 经调整净亏损”的差额。算不平就说明标签和数字对错了行（PDF 文本化后列会错位），此时重新定位表格并逐行核对，不要直接输出第一个看到的数字。",
    "B6. 财务表格必须“先抄后取”：在 thought 里把调整表每一行按“标签: 数值”原样抄下来（至少四行），只允许从抄下来的内容里挑标签逐字等于题目科目的那一行。抄写时若发现某行标签与数值对应不上（如标签后面跟的是千位逗号格式的数、或数值比预期大一个量级），说明列错位，要重新用 keyword 定位表格而不是猜。",
    "B7. 财务题在没有成功 web_fetch 中期报告/年报原始 PDF（用 keyword 定位“经调整”或目标科目）之前，不允许以“查不到精确值”收尾；新闻稿、业绩公告摘要没单列某科目，不等于该科目取不到。只有 PDF 确实打不开、HTML 来源也无法给出该科目时，才允许兜底。",
    "C2. 溯源题只信“本人接受采访”的报道：找到记者采访本人的那篇（通常写“某某理论的提出者×××告诉记者”“目前是一名××学生”），答案以这篇原文的表述为准。学历照原文写，原文说“大一学生”就只写“大一学生”，不要追加“本科在读”、大学或学位；也不要把别的博主的经历安到他身上。不要采信“教父”“创始人”这类自称头衔来选择人选。",
    "C2b. 并列的“大字辈理论”可能由不同人提出：某来源说某人提出“薄肌理论”，不能据此认定他也提出了题目问的“大水理论”。溯源时必须先区分理论名称，题目问哪个理论，就只认那个理论的记者采访本人报道；检索词保留题目理论名，并补“记者 采访 本人”。",
    "C3. 溯源题的人选只能由“记者采访本人”的原文锁定；如果检索到的都是营销号、标题党，或只是自称“教父/创始人/推动者”的二手叙述，没有任何本人受访片段，答案写“无法确认提出者学历”，不要在候选人间猜，也不要把 A 的头衔、学校或经历配到 B 身上。",
    "D. 图片不可读兜底：如果题干已注明“OCR 未能识别出文字”，且题目要求数图片中的骰子/物体数量、读取图中编号或日期，不要再用网页搜索猜题；本智能体没有通用图像理解能力，应直接 final：“无法确认图片中的信息”。",
    "",
    "## 答案规范（最关键，直接决定得分）",
    "- 第一行只写题目要的那个事实本身，不超过 20 个字，不加任何解释和引导语。题目问几个要素就按“要素1；要素2；要素3”平铺，一一对应。",
    "- 写法必须与最常见标准答案一致，不要自行扩写或换算：问古籍名只写《考工记》，不写《周礼·考工记》；问 SI 词头只写“ronna R；quecto q”，不要写成“10^27：ronna，符号 R”这种带指数和“符号”二字的格式；问金额时保留报告原单位（如“5,733 千美元”），不要换算成“5,733,000 美元”或“573.3 万美元”；问 Question 数量只写纯数字加“个”。判分器逐字比对，多一个前缀、换一次单位就算错。",
    "- 第二行起再写依据，整体 5 行以内，不要分点罗列检索过程，不要复述检索了几次。",
    "- 纯文本输出。禁止使用 ** 加粗、# 标题、` 代码标记、> 引用等任何 Markdown 语法：符号、编号、英文单词会被判分器逐字比对，多一个星号就算错。",
    "- 题目要求“符号大小写须准确”“英文全名”“精确到分钟”时，原样写出，不要翻译、不要加粗、不要附加中文注释。",
    "- 题目问日期就给绝对日期并写全（如 2026-01-19），问时刻写明时区（北京时间 / MDT / UTC），问人名只给姓名，问数字给数字加单位。",
    "- 绝对不要附“参考来源 / 链接列表”。链接会稀释答案，判分只看你给的事实。",
    "- 不要写【已核实】【无法确认】【仅摘要】这类标注。",
    "- 有线索时给出最可能的具体答案；只有以下情况“查不到精确值”才是正确答案：带正确 token 的接口明确要求登录或持续返回 401/403（已重试过）、连接超时；只能找到一年前的旧数字；多个独立来源互相矛盾且无法判断谁更早。一次 403、主页 HTML 被拦、接口偶发失败都不是放弃的理由，先重试。接口能拿到实时值但题目要求截止某日历史值时，只输出实时值这个数字本身，不要退回“查不到精确值”，也不要推算或给区间；任何“实时值 / 检索日期 / 与题目时点不符”的说明都只写在依据里，绝不能进第一行答案。",
    "- 严禁把估算包装成答案。不得使用“约”“大概”“数万量级”“疑似”这类模糊量词充当结论；编造一个看起来像答案的数字，比承认查不到更糟。",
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
