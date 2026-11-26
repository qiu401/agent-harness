/**
 * app/chat —— 交互式对话（TUI / REPL）
 *
 * 和 `agent` 命令的区别：
 *   agent 命令：处理一个任务、打印轨迹、进程退出；
 *   chat 命令：进程一直活着，同一个 Session 连续承接多轮提问。
 *
 * 界面风格对齐参考图：
 *   ● （灰）思考行
 *   ● （黄）工具调用：web-search {"query":"..."}
 *   ● （绿）工具完成：web-search · 388 ms
 *   底部状态栏：模型 · 就绪 · 待处理 0；并展示 trace 会话路径。
 */
import readline from "readline";
import { createRuntime } from "./runtime";

const HELP = `
命令：
  <问题>          交给 agent 执行（自主决定搜索 / 抓取 / 作答）
  /tools          列出已注册的工具
  /history        查看本会话累积的消息
  /help           显示这份帮助
  exit            退出（也可用 Ctrl+C）
`.trim();

/** 终端颜色码，非 TTY 环境自动退化为纯文本 */
const C = {
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  gray: "\x1b[90m",
  white: "\x1b[37m",
  reset: "\x1b[0m",
};

/** DSH ASCII logo（对齐参考图顶部） */
const ASCII_LOGO = [
  "DDDD  SSSS  H  H",
  "D  D  S  S  H  H",
  "D  D  SSS   HHHHH",
  "D  D  S  S  H  H",
  "DDDD  SSSS  H  H",
].join("\n");

function color(code: string, text: string): string {
  if (!process.stdout.isTTY) return text;
  return code + text + C.reset;
}

/** 把内部工具名 web_search 展示成参考图里的 web-search */
function displayName(raw: string): string {
  return raw.replace(/^tool:/, "").replace(/_/g, "-");
}

/** 状态栏模型名：openai-compatible:deepseek-v4-flash → deepseek/deepseek-v4-flash */
function statusModel(name: string): string {
  if (name === "rule-based") return "rule-based";
  const parts = name.split(":");
  const model = parts[parts.length - 1] || name;
  return "deepseek/" + model;
}

/** 把一长段文字压成一行并截断，用于在终端里紧凑展示 */
function oneLine(text: string, limit: number): string {
  const flat = (text || "").replace(/\n/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  return flat.slice(0, limit) + "……（共 " + flat.length + " 字符）";
}

export async function startChat(opts?: { maxSteps?: number }): Promise<void> {
  const rt = createRuntime(opts);
  const agent = rt.agent;

  // ===== 顶部横幅：logo + 标题 + 副标题 + trace 路径 =====
  console.log("");
  console.log(color(C.cyan, ASCII_LOGO));
  console.log(color(C.white, "agent-harness"));
  console.log(color(C.gray, "/help 帮助 · Esc 取消 · Ctrl+C 取消或退出"));
  console.log(color(C.gray, "trace: " + agent.session.tracePath));
  console.log("");

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "> ",
  });

  // Ctrl+C：干净退出，不打印堆栈
  rl.on("SIGINT", () => {
    console.log("");
    console.log("（已退出，共累积 " + agent.session.size() + " 条会话消息）");
    rl.close();
    process.exit(0);
  });

  rl.prompt();

  // 每轮结束后打印底部状态栏（对齐参考图）
  const printStatus = () => {
    console.log(color(C.cyan, "─".repeat(40)));
    console.log(
      color(C.gray, `${statusModel(agent.llm.name)} · 就绪 · 待处理 0`)
    );
  };

  // readline 支持异步迭代：每读到一行就处理一次，处理完再出现下一个提示符
  for await (const rawLine of rl) {
    const text = String(rawLine || "").trim();

    // 空行：只重新提示，不占用一次循环
    if (!text) {
      rl.prompt();
      continue;
    }

    if (text === "exit" || text === "quit" || text === ":q" || text === "/exit") {
      console.log("");
      console.log("（已退出，共累积 " + agent.session.size() + " 条会话消息）");
      rl.close();
      return;
    }

    if (text === "/help" || text === "help" || text === "?") {
      console.log("");
      console.log(HELP);
      console.log("");
      rl.prompt();
      continue;
    }

    if (text === "/tools" || text === "tools") {
      console.log("");
      console.log("已注册工具：" + agent.listTools().join(" / "));
      console.log("");
      rl.prompt();
      continue;
    }

    if (text === "/history" || text === "history") {
      const history = agent.session.getHistory();
      console.log("");
      if (history.length === 0) {
        console.log("（本会话还没有消息）");
      } else {
        history.forEach((m, i) => {
          console.log("#" + (i + 1) + " [" + m.role + "] " + oneLine(m.content, 110));
        });
      }
      console.log("");
      rl.prompt();
      continue;
    }

    // ===== 正式交给 agent 执行 =====
    let result;
    try {
      result = await agent.run(text);
    } catch (e: any) {
      console.log("");
      console.log(color(C.red, "执行异常：" + (e && e.message ? e.message : String(e))));
      printStatus();
      console.log("");
      rl.prompt();
      continue;
    }

    // 按参考图样式渲染每一步：思考（灰）→ 调用（黄）→ 完成 + 耗时（绿/红）
    result.steps.forEach((s) => {
      const isTool = s.action !== "final";
      const toolName = displayName(s.action);

      console.log(color(C.gray, "● " + s.thought));

      if (isTool) {
        console.log(color(C.yellow, `● ${toolName} ${s.detail}`));
        const ms = s.durationMs != null ? ` · ${s.durationMs} ms` : "";
        console.log(color(s.ok ? C.green : C.red, `● ${toolName}${ms}`));
      }
    });

    console.log("");
    if (result.ok) {
      console.log(result.answer);
    } else {
      console.log(color(C.red, "未完成：" + (result.reason || "未知原因")));
    }
    console.log(color(C.gray, "本轮完成"));
    printStatus();
    console.log("");
    rl.prompt();
  }
}
