import { planBenchSearch, setActiveBenchSearchPlan, formatBenchSearchPlan } from "../core/tools/search/query-planner";
import { within } from "../core/deadline";
import readline from "readline";
import { Runtime, createRuntime } from "./runtime";
import { runAgentLoop, LoopStep } from "../core/agent-loop";
import { loadLlmConfig } from "../core/llm";
import { getEnabledBackends } from "../core/tools/search";
import { searchImages } from "../core/tools/image-search";
import { downloadImage, openWithSystem } from "./image-open";
import { printImageFile } from "./image-render";

/**
 * 终端界面层
 * 负责所有"看得见"的东西：颜色、卡框、换行对齐、富文本渲染、交互循环。
 * 这里不写任何检索/模型逻辑，只消费 runtime 和 agent-loop 的结果。
 */

/** 颜色表（全部是完整 ANSI 序列，避免出现裸露的 "1;36" 文本） */
const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  underline: "\x1b[4m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
  white: "\x1b[97m",
  cyanBold: "\x1b[1;36m",
  redBold: "\x1b[1;31m",
  yellowBold: "\x1b[1;33m",
  frame: "\x1b[38;5;80m",
  frameTitle: "\x1b[1;38;5;80m",
};

const supportsColor = !!process.stdout.isTTY && process.env.TERM !== "dumb";
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** 统一的着色函数：传 "1;36" 或完整序列都行，自动补 \x1b[ 与 m */
function style(code: string, text: string): string {
  if (!supportsColor) return text;
  const ansi = code.charAt(0) === "\x1b" ? code : "\x1b[" + code + "m";
  return ansi + text + C.reset;
}

/** 去掉 ANSI 后的可见长度，中文/全角按 2 计 */
function visibleWidth(text: string): number {
  const plain = text.replace(ANSI_RE, "");
  let width = 0;
  for (const ch of plain) {
    const code = ch.codePointAt(0) || 0;
    if (code > 0xffff) {
      width += 2;
      continue;
    }
    width += code >= 0x1100 && (
      code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff)
    ) ? 2 : 1;
  }
  return width;
}

function padRight(text: string, width: number): string {
  const gap = width - visibleWidth(text);
  return gap > 0 ? text + " ".repeat(gap) : text;
}

/** 按显示宽度折行；续行可选统一缩进 */
function wrapDisplay(text: string, width: number, indent?: string): string[] {
  const limit = Math.max(width, 10);
  const prefix = indent || "";
  if (text.length === 0) return [""];

  const out: string[] = [];
  let line = "";
  let lineWidth = 0;
  let currentPrefix = "";

  for (const ch of text) {
    const chWidth = visibleWidth(ch);
    if (lineWidth + chWidth > limit) {
      out.push(currentPrefix + line);
      currentPrefix = prefix;
      line = ch;
      lineWidth = chWidth;
    } else {
      line += ch;
      lineWidth += chWidth;
    }
  }
  out.push(currentPrefix + line);
  return out;
}

/** 取终端列数 */
function terminalColumns(): number {
  const cols = process.stdout.columns;
  if (cols && cols > 20) return cols;
  return 100;
}

// ---------------------------------------------------------------------------
// 富文本渲染
// ---------------------------------------------------------------------------

/** 保护已渲染片段，避免被后续正则二次匹配 */
function makeGuard(): { protect: (s: string) => string; restore: (s: string) => string } {
  const parts: string[] = [];
  return {
    protect(s: string): string {
      parts.push(s);
      return "\u0000" + (parts.length - 1) + "\u0000";
    },
    restore(s: string): string {
      let out = s;
      for (let i = parts.length - 1; i >= 0; i--) {
        out = out.split("\u0000" + i + "\u0000").join(parts[i]);
      }
      return out;
    },
  };
}

/** 行内渲染：链接、裸 URL、加粗、行内代码 */
function renderInline(text: string): string {
  if (!supportsColor) return text;

  const guard = makeGuard();
  let s = text;

  // 1. Markdown 链接 [标题](url)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
    return guard.protect(style("36", label) + style("90", " (" + url + ")"));
  });

  // 2. 裸 URL：青色下划线
  s = s.replace(/(^|[^0-9A-Za-z])(https?:\/\/[^\s，。、）；)】"'<>]+)/g, (_m, pre: string, url: string) => {
    return pre + guard.protect(style("4;36", url));
  });

  // 3. 行内代码：青底反白风格用纯青色替代，保证兼容
  s = s.replace(/`([^`\n]+)`/g, (_m, code: string) => guard.protect(style("36", code)));

  // 4. 加粗
  s = s.replace(/\*\*([^*\n]+)\*\*/g, (_m, bold: string) => guard.protect(style("1", bold)));

  return guard.restore(s);
}

/** 表格渲染：列宽自适应，整体超宽时降级为“字段：值” */
function renderTable(rows: string[][], width: number): string[] {
  if (rows.length === 0) return [];

  const cols = rows[0].length;
  const widths: number[] = [];
  for (let c = 0; c < cols; c++) {
    let max = 0;
    for (const row of rows) {
      max = Math.max(max, visibleWidth(row[c] || ""));
    }
    widths.push(Math.min(max, 24));
  }

  const total = widths.reduce((a, b) => a + b, 0) + (cols - 1) * 3;
  if (total > width) {
    // 降级：表头 + 每行按“字段：值”展开
    const out: string[] = [];
    const header = rows[0];
    for (let r = 1; r < rows.length; r++) {
      for (let c = 0; c < cols; c++) {
        const key = header[c] || "";
        const value = rows[r][c] || "";
        out.push("  " + style("36", key + "：") + value);
      }
      if (r < rows.length - 1) out.push("");
    }
    return out;
  }

  const out: string[] = [];
  rows.forEach((row, index) => {
    const cells = row.map((cell, c) => padRight(" " + cell + " ", widths[c] + 2));
    const line = cells.join(style("90", "│"));
    if (index === 0) {
      out.push(style("1;36", line));
      out.push(style("90", "─".repeat(Math.min(total, width))));
    } else {
      out.push(line);
    }
  });
  return out;
}

/** 把答案渲染成终端行：标题、列表、引用、代码块、表格、分隔线 */
function renderAnswerLines(answer: string, width: number): string[] {
  const lines = answer.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];

  let inCode = false;
  let tableBuffer: string[][] = [];

  const flushTable = () => {
    if (tableBuffer.length > 0) {
      out.push(...renderTable(tableBuffer, width));
      tableBuffer = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // ---- 代码块 ----
    if (/^```/.test(trimmed)) {
      flushTable();
      inCode = !inCode;
      if (inCode && trimmed.length > 3) {
        out.push(style("90", "  " + trimmed.replace(/^```/, "")));
      }
      continue;
    }
    if (inCode) {
      for (const codeLine of wrapDisplay(raw, width, "  ")) {
        out.push(style("90", codeLine));
      }
      continue;
    }

    // ---- 表格 ----
    if (/^\|.*\|$/.test(trimmed) || /^\|.*$/.test(trimmed)) {
      const cells = trimmed
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) {
        continue;
      }
      tableBuffer.push(cells);
      continue;
    }
    flushTable();

    // ---- 空行 ----
    if (trimmed === "") {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      continue;
    }

    // ---- 分隔线 ----
    if (/^-{3,}$/.test(trimmed) || /^_{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
      out.push(style("90", "─".repeat(Math.min(width, 60))));
      continue;
    }

    // ---- 标题 ----
    const heading = /^#{1,6}\s+(.*)$/.exec(trimmed);
    if (heading) {
      const text = renderInline(heading[1].replace(/\*\*/g, ""));
      for (const titleLine of wrapDisplay(text, width, "")) {
        out.push(style("1;36", titleLine));
      }
      continue;
    }

    // ---- 引用 ----
    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      const wrapped = wrapDisplay(quote[1], width - 2, "");
      for (const line of wrapped) {
        out.push(style("90", "│ ") + style("90", line));
      }
      continue;
    }

    // ---- 列表 ----
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    if (listMatch) {
      const indent = listMatch[1] || "";
      const marker = listMatch[2];
      const isNumber = /\d/.test(marker);
      const bullet = isNumber ? marker.replace(/[)]$/, ".") : "•";
      const content = listMatch[3];
      const prefixPlain = indent + bullet + " ";
      const wrapped = wrapDisplay(content, width - visibleWidth(prefixPlain), " ".repeat(visibleWidth(prefixPlain)));
      wrapped.forEach((lineText, idx) => {
        if (idx === 0) {
          out.push(style("36", indent + bullet) + " " + renderInline(lineText));
        } else {
          out.push(renderInline(lineText));
        }
      });
      continue;
    }

    // ---- 普通段落 ----
    for (const plainLine of wrapDisplay(trimmed, width, "")) {
      out.push(renderInline(plainLine));
    }
  }

  flushTable();
  return out;
}

// ---------------------------------------------------------------------------
// 卡框
// ---------------------------------------------------------------------------

interface CardOptions {
  title: string;
  accent: string;
  titleAccent: string;
}

/** 打印带标题栏的卡框，宽度自适应终端 */
function printCard(bodyLines: string[], options: CardOptions): void {
  const terminal = terminalColumns();
  const outerWidth = Math.min(96, Math.max(56, terminal - 2));
  const paddingX = 2;
  const innerWidth = outerWidth - 2 - paddingX * 2;

  const frame = (code: string, text: string) => style(code, text);
  const accent = options.accent;
  const titleText = " ◆ " + options.title + " ";
  const titleWidth = visibleWidth(titleText);
  const filler = "─".repeat(Math.max(outerWidth - 2 - titleWidth - 2, 1));

  console.log("");
  console.log(frame(accent, "┌─") + style(options.titleAccent, titleText) + frame(accent, filler + "┐"));

  console.log(frame(accent, "│") + " ".repeat(outerWidth - 2) + frame(accent, "│"));

  for (const line of bodyLines) {
    const content = " ".repeat(paddingX) + padRight(line, innerWidth) + " ".repeat(paddingX);
    console.log(frame(accent, "│") + content + frame(accent, "│"));
  }

  console.log(frame(accent, "│") + " ".repeat(outerWidth - 2) + frame(accent, "│"));
  console.log(frame(accent, "└" + "─".repeat(outerWidth - 2) + "┘"));
  console.log("");
}

/** 渲染并打印答案卡片 */
function printAnswerCard(answer: string): void {
  const terminal = terminalColumns();
  const outerWidth = Math.min(96, Math.max(56, terminal - 2));
  const innerWidth = outerWidth - 2 - 4;
  const bodyLines = renderAnswerLines(answer, innerWidth);
  printCard(bodyLines, { title: "Agent 回答", accent: "38;5;80", titleAccent: "1;38;5;80" });
}

/** 错误卡片：模型/网络失败时的统一展示 */
function printErrorCard(reason: string): void {
  const terminal = terminalColumns();
  const outerWidth = Math.min(96, Math.max(56, terminal - 2));
  const innerWidth = outerWidth - 2 - 4;
  const bodyLines = wrapDisplay(reason, innerWidth, "").map((line) => style("31", line));
  printCard(bodyLines, { title: "执行中断", accent: "38;5;167", titleAccent: "1;38;5;167" });
}

// ---------------------------------------------------------------------------
// 轨迹、头部、状态栏
// ---------------------------------------------------------------------------

/** 工具名到图标与展示名的映射 */
function toolLabel(action: string): { icon: string; name: string } {
  if (action.indexOf("tool:web_search") !== -1) return { icon: "◇", name: "web-search" };
  if (action.indexOf("tool:web_fetch") !== -1) return { icon: "◆", name: "web-fetch" };
  const raw = action.replace(/^tool:/, "");
  return { icon: "◇", name: raw || "工具" };
}

/** 单步轨迹：思考 + 调用 + 结果 */
function printStep(step: LoopStep, total: number): void {
  const head = style("90", "  " + String(step.index + 1).padStart(2, "0") + "/" + String(total).padStart(2, "0"));

  if (step.action === "final") {
    return; // 最终答案走卡片，不重复打印
  }

  if (step.action === "parse_error") {
    console.log(head + " " + style("33", "◎ 格式纠正") + style("90", " · " + step.detail));
    return;
  }

  if (step.action === "llm_error") {
    console.log(head + " " + style("31", "✕ 模型调用失败") + style("90", " · " + step.observation.slice(0, 120)));
    return;
  }

  const tool = toolLabel(step.action);
  if (step.thought) {
    const thoughtLines = wrapDisplay(step.thought, Math.max(terminalColumns() - 12, 40), "     ");
    console.log(head + " " + style("35", "◎ 思考：") + style("90", thoughtLines[0]));
    for (let i = 1; i < thoughtLines.length; i++) {
      console.log(style("90", thoughtLines[i]));
    }
  }

  const statusText = step.ok ? style("32", "完成") : style("31", "失败");
  const elapsed = step.durationMs ? style("90", " · " + (step.durationMs / 1000).toFixed(1) + "s") : "";
  console.log(
    "       " +
      style("33", tool.icon + " 调用 ") +
      style("1", tool.name) +
      style("90", " → " + step.detail.slice(0, 60)) +
      "  " +
      statusText +
      elapsed
  );

  if (!step.ok) {
    const firstLine = String(step.observation || "").split("\n")[0].slice(0, 120);
    console.log(style("31", "         " + firstLine));
  }
}

/** 头部 logo */
function printHeader(model: string, projectRoot: string): void {
  const width = Math.min(96, Math.max(56, terminalColumns() - 2));
  console.log("");
  console.log(style("1;38;5;80", "◆ agent-harness") + style("90", "  ·  web-search + web-fetch · ReAct"));
  console.log(style("90", "─".repeat(width)));
  console.log(
    style("90", "模型 ") + style("36", model) +
    style("90", "   工作目录 ") + style("37", projectRoot)
  );
  console.log(style("90", "输入问题开始对话；/help 查看命令，exit 退出。"));
  console.log("");
}

/** 底部状态栏 */
function printStatus(model: string, pending: number): void {
  const backends = getEnabledBackends().map((b) => b.name).join(",") || "无";
  console.log("");
  console.log(
    style("90", "◆ ") +
      style("36", model) +
      style("90", " · 搜索后端 ") +
      style("37", backends) +
      style("90", " · 就绪 · 待处理 ") +
      style(pending > 0 ? "33" : "32", String(pending))
  );
}

// ---------------------------------------------------------------------------
// 本地命令
// ---------------------------------------------------------------------------

function printHelp(): void {
  const rows: string[][] = [
    ["命令", "作用"],
    ["/help", "显示命令说明"],
    ["/tools", "列出已加载的插件与工具"],
    ["/history", "查看当前会话的消息条数与前几轮内容"],
    ["/pic 关键词", "搜索图片并直接弹出系统看图器（默认 2 张）"],
    ["/img 图片地址", "下载指定图片地址并弹出看图器"],
    ["/clear", "清屏"],
    ["/env", "查看模型与搜索配置（不显示 Key）"],
    ["exit", "退出程序（也可用 quit / :q / /exit）"],
  ];
  console.log("");
  console.log(...renderTable(rows, Math.min(96, terminalColumns() - 2)));
  console.log("");
}

function printTools(runtime: Runtime): void {
  console.log("");
  console.log(style("1;36", "已加载插件：") + style("37", runtime.loader.listPlugins().join("、")));
  console.log(style("90", "─".repeat(Math.min(80, terminalColumns() - 2))));
  for (const tool of runtime.loader.listTools()) {
    console.log(style("36", "◆ " + tool.name));
    console.log("  " + style("90", tool.description));
    for (const [key, desc] of Object.entries(tool.parameters)) {
      console.log("  " + style("33", key) + style("90", "：" + desc));
    }
    console.log("");
  }
}

function printHistory(runtime: Runtime): void {
  const history = runtime.session.getHistory();
  console.log("");
  console.log(style("1;36", "会话 ") + style("37", runtime.session.id) + style("90", " · 共 " + history.length + " 条消息"));
  console.log(style("90", "轨迹文件：" + runtime.session.tracePath));
  const recent = history.slice(-8);
  for (const record of recent) {
    const roleColor = record.role === "user" ? "33" : record.role === "tool" ? "90" : "36";
    const oneLine = record.content.replace(/\s+/g, " ").slice(0, 100);
    console.log(style(roleColor, record.role.padEnd(8)) + style("90", oneLine));
  }
  console.log("");
}

function printEnvInfo(): void {
  console.log("");
  console.log(style("1;36", "模型配置"));
  console.log("  " + style("33", "LLM_BASE_URL") + "  " + style("37", process.env.LLM_BASE_URL || "https://api.deepseek.com"));
  console.log("  " + style("33", "LLM_MODEL") + "     " + style("37", process.env.LLM_MODEL || "deepseek-chat"));
  console.log("  " + style("33", "LLM_API_KEY") + "   " + style("37", process.env.LLM_API_KEY ? "已配置（隐藏显示）" : style("31", "未配置")));
  console.log("");
  console.log(style("1;36", "搜索后端"));
  const enabled = getEnabledBackends();
  if (enabled.length === 0) {
    console.log("  " + style("31", "无可用后端：请在 .env 里设置 SEARCH_BACKENDS=bing"));
  } else {
    for (const backend of enabled) {
      console.log("  " + style("32", "✓ " + backend.name) + style("90", " · " + backend.label));
    }
  }
  console.log("");
}

// ---------------------------------------------------------------------------
// 交互主循环
// ---------------------------------------------------------------------------

/** 处理一次提问：跑 ReAct 循环并渲染结果 */
/** 单轮最大步数：.env 里 MAX_STEPS 可调，默认 30，上限 60 */
function resolveMaxSteps(): number {
  const raw = Number(process.env.MAX_STEPS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.floor(raw), 60);
  }
  return 30;
}

async function handleQuestion(runtime: Runtime, question: string, model: string): Promise<void> {
  console.log("");
  const maxSteps = Math.min(resolveMaxSteps(),question.length>160?16:12);
  const deadlineMs=Date.now()+130000;
  let plannedQuestion=question;
  setActiveBenchSearchPlan(null);
  if(question.length>200 && /排除|不是|并非|except|excluding|was not|not the company/i.test(question)) {
    try { const plan=await within(()=>planBenchSearch(question),12000,"检索规划");
      if(plan){setActiveBenchSearchPlan(plan);plannedQuestion=question+"\n\n"+formatBenchSearchPlan(plan);}
    } catch { /* continue with original question */ }
  }
  const result = await runAgentLoop(runtime.session, plannedQuestion, {
    maxSteps, profile:"chat-bench", deadlineMs,
    onStep: (step) => printStep(step,maxSteps),
  }).finally(()=>setActiveBenchSearchPlan(null));


  if (result.ok) {
    printAnswerCard(result.answer);
    printStatus(model, 0);
    return;
  }

  printErrorCard(result.reason || "未能得到答案");
  printStatus(model, 0);
}

/**
 * 图片命令
 * /pic 关键词  -> 图片搜索 + 下载 + 调用系统看图器弹窗
 * /img 图片地址 -> 直接下载并弹窗
 */
async function handleImageCommand(input: string): Promise<void> {
  const trimmed = input.trim();
  const spaceIndex = trimmed.indexOf(" ");
  const command = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
  const argument = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();

  if (!argument) {
    console.log(style("33", command === "/img" ? "用法：/img https://example.com/a.jpg" : "用法：/pic 猫咪 或者 /pic 猫咪 3"));
    return;
  }

  console.log("");
  if (command === "/img") {
    console.log(style("90", "正在下载图片…"));
    const file = await downloadImage(argument);
    // 终端能画就直接画在终端里；画不了才退回系统看图器
    if (!printImageFile(file)) {
      try {
        openWithSystem(file);
        console.log(style("32", "已弹出看图器：") + style("37", file));
      } catch {
        console.log(style("32", "已保存：") + style("37", file));
      }
    }
    console.log(style("90", "原图地址：" + argument));
    return;
  }

  // /pic 关键词 [数量]
  const parts = argument.split(/\s+/);
  let openCount = 2;
  if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) {
    openCount = Math.min(Math.max(Number(parts.pop()), 1), 5);
  }
  const keyword = parts.join(" ");

  console.log(style("90", "正在搜索图片：" + keyword));
  const items = await searchImages(keyword, Math.max(openCount + 2, 6));

  items.forEach((item, index) => {
    console.log("  " + style("36", String(index + 1) + ".") + " " + style("4;36", item.url));
  });
  console.log("");

  const targets = items.slice(0, openCount);
  for (const item of targets) {
    try {
      const file = await downloadImage(item.url);
      if (!printImageFile(file)) {
        try {
          openWithSystem(file);
          console.log(style("32", "已弹出：") + style("37", file));
        } catch {
          console.log(style("32", "已保存：") + style("37", file));
        }
      }
    } catch (err: any) {
      console.log(style("31", "下载失败：" + item.url + " -> " + String((err && err.message) || err)));
    }
  }
  console.log(style("90", "共弹出 " + targets.length + " 张，剩余链接可点开浏览器预览。"));
}

export async function startChat(): Promise<void> {
  const runtime = createRuntime();

  let model = process.env.LLM_MODEL || "deepseek-chat";
  try {
    model = loadLlmConfig().model;
  } catch (err: any) {
    console.error("");
    console.error(style("31", "配置错误：" + String((err && err.message) || err)));
    console.error(style("90", "请复制 .env.example 为 .env，填入 LLM_API_KEY 后重试。"));
    console.error("");
    return;
  }

  printHeader(model, runtime.projectRoot);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  let busy = false;
  let closePending = false;

  const prompt = () => {
    rl.setPrompt(style("1;36", "你：") + " ");
    rl.prompt();
  };

  const finish = () => {
    console.log("");
    console.log(style("90", "会话已结束，轨迹已保存到 " + runtime.session.tracePath));
    console.log("");
  };

  rl.on("line", (input: string) => {
    const text = input.trim();

    if (text === "") {
      prompt();
      return;
    }

    if (busy) {
      console.log(style("33", "  请等待当前问题处理完成，或按 Ctrl+C 中断。"));
      return;
    }

    const local = text.toLowerCase();
    if (local === "exit" || local === "quit" || local === ":q" || local === "/exit") {
      rl.close();
      return;
    }
    if (local === "/help") {
      printHelp();
      prompt();
      return;
    }
    if (local === "/tools") {
      printTools(runtime);
      prompt();
      return;
    }
    if (local === "/history") {
      printHistory(runtime);
      prompt();
      return;
    }
    if (local === "/env") {
      printEnvInfo();
      prompt();
      return;
    }
    if (local === "/clear" || local === "clear") {
      console.clear();
      printHeader(model, runtime.projectRoot);
      prompt();
      return;
    }

    if (local.startsWith("/pic ") || local.startsWith("/img ")) {
      busy = true;
      handleImageCommand(text)
        .catch((err: any) => {
          printErrorCard("图片命令失败：" + String((err && err.message) || err));
        })
        .then(() => {
          busy = false;
          if (closePending) {
            finish();
            process.exit(0);
            return;
          }
          prompt();
        });
      return;
    }

    busy = true;
    handleQuestion(runtime, text, model)
      .catch((err: any) => {
        printErrorCard("运行异常：" + String((err && err.message) || err));
      })
      .then(() => {
        busy = false;
        if (closePending) {
          finish();
          process.exit(0);
          return;
        }
        prompt();
      });
  });

  rl.on("close", () => {
    // 还在处理问题时不要立刻退出，等这一轮把结果打印完
    if (busy) {
      closePending = true;
      return;
    }
    finish();
    process.exit(0);
  });

  prompt();
}
