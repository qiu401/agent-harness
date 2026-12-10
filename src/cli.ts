import fs from "fs";
import { createRuntime } from "./app/runtime";
import { startChat } from "./app/chat";
import { getTool } from "./core/tools";
import { runAgentLoop } from "./core/agent-loop";
import { searchImages } from "./core/tools/image-search";
import { downloadImage, openWithSystem } from "./app/image-open";

/** 读取管道输入（非 TTY 时）；终端直接运行返回空串，不阻塞 */
function readStdin(): string {
  try {
    if (process.stdin.isTTY) return "";
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** 单轮最大步数：MAX_STEPS 可调，默认 30，上限 60 */
function resolveMaxSteps(): number {
  const raw = Number(process.env.MAX_STEPS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.floor(raw), 60);
  }
  return 30;
}

/** 命令行用法说明 */
function usage(): void {
  console.log("");
  console.log("用法：node dist/cli.js <命令> [参数]");
  console.log("");
  console.log("  chat                        启动交互式 Agent（默认）");
  console.log("  ask \"问题\"                  单轮问答，只输出答案文本（供评测/脚本调用）");
  console.log("  web-search \"关键词\" [条数]  直接调用 web_search 工具");
  console.log("  web-fetch \"url\"             直接调用 web_fetch 工具");
  console.log("  image-search \"关键词\" [条数] 搜索图片直链");
  console.log("  img \"图片地址\"              下载并用系统看图器打开");
  console.log("  tools                       列出已注册工具");
  console.log("  help                        显示本说明");
  console.log("");
  console.log("示例：node dist/cli.js web-search \"红果短剧 热播榜\" 3");
  console.log("");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0] || "chat";

  if (command === "chat") {
    await startChat();
    return;
  }

  if (command === "help" || command === "-h" || command === "--help") {
    usage();
    return;
  }

  // 以下命令都需要 .env 里的配置
  const runtime = createRuntime();

  if (command === "ask") {
    const fromArgs = argv.slice(1).join(" ").trim();
    const question = fromArgs || readStdin().trim();
    if (!question) {
      console.error("缺少问题：node dist/cli.js ask \"你的问题\"，或通过标准输入传入");
      process.exitCode = 1;
      return;
    }

    const result = await runAgentLoop(runtime.session, question, {
      maxSteps: resolveMaxSteps(),
      onStep: () => {
        /* 静默：只在标准输出打印最终答案，便于脚本与评测读取 */
      },
    });

    if (result.ok) {
      process.stdout.write(result.answer.trim() + "\n");
      return;
    }

    console.error(result.reason || "未能得到答案");
    process.exitCode = 1;
    return;
  }

  if (command === "tools") {
    console.log("");
    for (const tool of runtime.loader.listTools()) {
      console.log("◆ " + tool.name);
      console.log("  " + tool.description);
      for (const [key, desc] of Object.entries(tool.parameters)) {
        console.log("  - " + key + "：" + desc);
      }
      console.log("");
    }
    return;
  }

  if (command === "web-search") {
    const query = argv[1];
    if (!query) {
      console.error("缺少检索关键词，例如：node dist/cli.js web-search \"红果短剧 热播榜\" 3");
      process.exitCode = 1;
      return;
    }
    let limit = Number(argv[2]);
    if (!limit || limit < 1) limit = 5;

    const tool = getTool("web_search");
    if (!tool) {
      console.error("未找到 web_search 工具");
      process.exitCode = 1;
      return;
    }

    const result = await tool.run({ query: query, limit: limit });
    console.log(result.ok ? result.content : "检索失败：" + (result.error || "未知错误"));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === "image-search") {
    const keyword = argv[1];
    if (!keyword) {
      console.error("缺少关键词，例如：node dist/cli.js image-search \"红果短剧 海报\" 5");
      process.exitCode = 1;
      return;
    }
    let limit = Number(argv[2]);
    if (!limit || limit < 1) limit = 5;

    const items = await searchImages(keyword, limit);
    items.forEach((item, index) => {
      console.log((index + 1) + ". " + item.url);
    });
    return;
  }

  if (command === "img") {
    const url = argv[1];
    if (!url) {
      console.error("缺少图片地址，例如：node dist/cli.js img \"https://example.com/a.jpg\"");
      process.exitCode = 1;
      return;
    }
    const file = await downloadImage(url);
    openWithSystem(file);
    console.log("已保存：" + file);
    return;
  }

  if (command === "web-fetch") {
    const url = argv[1];
    if (!url) {
      console.error("缺少 url，例如：node dist/cli.js web-fetch \"https://example.com\"");
      process.exitCode = 1;
      return;
    }

    const tool = getTool("web_fetch");
    if (!tool) {
      console.error("未找到 web_fetch 工具");
      process.exitCode = 1;
      return;
    }

    const result = await tool.run({ url: url });
    console.log(result.ok ? result.content : "抓取失败：" + (result.error || "未知错误"));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  console.error("未知命令：" + command);
  usage();
  process.exitCode = 1;
}

main().catch((err: any) => {
  console.error("启动失败：" + String((err && err.message) || err));
  process.exit(1);
});
