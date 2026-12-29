"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const deadline_1 = require("./core/deadline");
const fs_1 = __importDefault(require("fs"));
const all_pages_utils_1 = require("./core/tools/all-pages-utils");
const path_1 = __importDefault(require("path"));
require("./core/tls/trust");
const runtime_1 = require("./app/runtime");
const chat_1 = require("./app/chat");
const tools_1 = require("./core/tools");
const search_1 = require("./core/tools/search");
const deepseek_1 = require("./core/tools/search/deepseek");
const query_planner_1 = require("./core/tools/search/query-planner");
const bench_answer_1 = require("./core/bench-answer");
const agent_loop_1 = require("./core/agent-loop");
const image_search_1 = require("./core/tools/image-search");
const image_open_1 = require("./app/image-open");
const ocr_1 = require("./core/vision/ocr");
const vlm_1 = require("./core/vision/vlm");
/** 评测排障：把未捕获异常与进程退出状态写到本地临时日志（不写 stdout，不影响评测协议输出） */
function diagLog(message) {
    try {
        const diagPath = path_1.default.join(process.env.TEMP || process.env.TMP || ".", "hb-agent-diag.log");
        fs_1.default.appendFileSync(diagPath, new Date().toISOString() + " pid=" + process.pid + " " + message + "\n", "utf8");
    }
    catch {
        /* 诊断日志失败可忽略 */
    }
}
process.on("uncaughtException", (err) => {
    diagLog("uncaughtException: " + String((err && (err.stack || err.message)) || err));
    process.exit(1);
});
process.on("unhandledRejection", (err) => {
    diagLog("unhandledRejection: " + String((err && (err.stack || err.message)) || err));
    process.exit(1);
});
process.on("exit", (code) => diagLog("exit code=" + code));
/** 读取管道输入（非 TTY 时）；终端直接运行返回空串，不阻塞 */
function readStdin() {
    try {
        if (process.stdin.isTTY)
            return "";
        const buf = fs_1.default.readFileSync(0);
        const utf8 = buf.toString("utf8");
        // Runner 的 .NET 启动器把 prompt 写到子进程 stdin 时用的是系统 ANSI 编码（中文 Windows 为 GBK），
        // 如果按 UTF-8 解会出现 U+FFFD 乱码；此时用 GBK 重新解码即可还原题面。
        if (utf8.indexOf("\uFFFD") >= 0) {
            try {
                return new TextDecoder("gbk").decode(buf);
            }
            catch {
                /* 当前 Node 不支持 GBK 时保留原结果 */
            }
        }
        return utf8;
    }
    catch {
        return "";
    }
}
/** 兼容纯文本、Runner JSON 输入和常见图片附件字段；不绑定某个题目的图片地址。 */
function decodeBenchInput(raw) {
    const fallback = { prompt: String(raw || "").trim(), imageUrls: [], localImages: [], temporaryImages: [] };
    const text = fallback.prompt;
    if (!text || text[0] !== "{")
        return fallback;
    let obj;
    try {
        obj = JSON.parse(text);
    }
    catch {
        return fallback;
    }
    if (!obj || typeof obj !== "object")
        return fallback;
    const promptField = ["prompt", "question", "input_text", "inputText", "text", "instruction"]
        .map((key) => obj[key])
        .find((value) => typeof value === "string" && value.trim()) || "";
    const imageCandidates = [];
    const collectImageValues = (value) => {
        if (value === null || value === undefined)
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                collectImageValues(item);
            return;
        }
        if (typeof value === "object") {
            for (const key of ["url", "href", "src", "path", "file", "image_url", "imageUrl", "base64", "data", "image", "value"]) {
                if (value[key] !== undefined && value[key] !== null)
                    collectImageValues(value[key]);
            }
            return;
        }
        const textValue = String(value || "").trim();
        if (textValue)
            imageCandidates.push(textValue);
    };
    const imageFields = [
        "input_image", "inputImage", "image", "image_url", "imageUrl", "image_urls", "imageUrls",
        "images", "attachment", "attachments", "media", "input_images", "inputImages",
        "local_images", "localImages", "image_path", "imagePath", "image_file", "imageFile", "files",
    ];
    for (const key of imageFields) {
        if (obj[key] !== undefined && obj[key] !== null)
            collectImageValues(obj[key]);
    }
    const imageValues = Array.from(new Set(imageCandidates));
    const input = { prompt: String(promptField || "").trim(), imageUrls: [], localImages: [], temporaryImages: [] };
    for (const value of imageValues) {
        const dataMatch = /^data:image\/(png|jpe?g|gif|webp);base64,([\s\S]+)$/i.exec(value);
        const bareBase64 = !dataMatch && value.length >= 100 && value.length <= 6 * 1024 * 1024 && /^[A-Za-z0-9+/=\r\n]+$/.test(value);
        if (dataMatch || bareBase64) {
            try {
                const buffer = Buffer.from(dataMatch ? dataMatch[2] : value, "base64");
                if (buffer.length < 16 || buffer.length > 4 * 1024 * 1024)
                    continue;
                const signature = buffer.subarray(0, 12);
                const ext = signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? ".png" :
                    signature[0] === 255 && signature[1] === 216 ? ".jpg" :
                        signature.toString("ascii", 0, 3) === "GIF" ? ".gif" :
                            signature.toString("ascii", 0, 4) === "RIFF" && signature.toString("ascii", 8, 12) === "WEBP" ? ".webp" : "";
                if (!ext)
                    continue;
                const tmp = path_1.default.join(process.env.TEMP || process.env.TMP || ".", "bench-input-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ext);
                fs_1.default.writeFileSync(tmp, buffer);
                input.localImages.push(tmp);
                input.temporaryImages.push(tmp);
            }
            catch {
                /* 临时图片不可用时保留题面文本 */
            }
        }
        else if (/^https?:\/\//i.test(value)) {
            input.imageUrls.push(value);
        }
        else if (value && fs_1.default.existsSync(value)) {
            input.localImages.push(value);
        }
    }
    return input;
}
/** 单轮最大步数：MAX_STEPS 可调，默认 30，上限 60 */
function resolveMaxSteps() {
    const raw = Number(process.env.MAX_STEPS);
    if (Number.isFinite(raw) && raw > 0) {
        return Math.min(Math.floor(raw), 60);
    }
    return 30;
}
/** 去掉答案里残留的 Markdown 强调符号，避免判分器被星号/反引号干扰 */
function stripAnswerMarkdown(text) {
    return String(text || "")
        .replace(/\*\*/g, "")
        .replace(/`/g, "")
        .replace(/^\s*[-*]\s+/gm, "")
        .trim();
}
/** 去掉答案里可能残留的决策 JSON，只留纯文本 */
function plainAnswer(raw) {
    const text = String(raw || "").trim();
    if (!text.startsWith("{"))
        return stripAnswerMarkdown(text);
    try {
        const obj = JSON.parse(text);
        if (obj && typeof obj.answer === "string")
            return stripAnswerMarkdown(obj.answer.trim());
    }
    catch {
        /* 解析失败走下面的正则兜底 */
    }
    const matched = text.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (matched) {
        try {
            return stripAnswerMarkdown(JSON.parse('"' + matched[1] + '"').trim());
        }
        catch {
            return matched[1];
        }
    }
    return stripAnswerMarkdown(text)
        .replace(/^\s*(第一行答案|最终答案|答案|结论|回答)\s*[:：]\s*/gm, "")
        .trim();
}
/**
 * Bench 提交答案清理：过滤依据/说明/来源引用/工具错误/“无法确认”等非答案行，
 * 保留多字段事实行；单行题行为不变，多行答案用分号合并。
 * 具体实现放在 bench-answer.ts 中，便于离线回归测试。
 */
function firstLineAnswer(text, prompt = "") {
    return (0, bench_answer_1.cleanBenchAnswer)(text, prompt);
}
/** 通用答案清理：只做格式层处理，不针对任何具体题目改写内容 */
function normalizeBenchAnswer(_prompt, line) {
    return String(line || "").trim();
}
/**
 * Runner 的 .NET 启动器把子进程 stdout 按 GBK 转出，中文答案会变成非 UTF-8 字节。
 * 把 JSON 里的非 ASCII 字符统一转成 \uXXXX 转义，stdout 全为 ASCII（天然是合法 UTF-8），
 * Runner 解析 JSON 后仍能得到原始中文，且不会触发 stdout 编码校验。
 */
function asciiJson(value) {
    return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) => {
        return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
    });
}
/** 轨迹文本里省略带签名的附件链接，只留编号，避免凭证外泄 */
function scrubLinks(text) {
    return String(text || "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[$1]")
        .replace(/\[(附件\s*\d+)\]\([^)]*\)/g, "[$1]");
}
/** 写本题轨迹文件：每行一个完整对象，seq 连续、turn 从 1 开始 */
function writeTrace(tracePath, prompt, steps, answer) {
    const turn = 1;
    let seq = 0;
    const rows = [];
    const now = () => Date.now();
    rows.push({ seq: seq++, turn: turn, time: now(), role: "user", content: scrubLinks(prompt) });
    for (const step of steps) {
        if (step.thought) {
            rows.push({ seq: seq++, turn: turn, time: now(), role: "assistant", content: scrubLinks(step.thought) });
        }
        if (step.action && step.action.indexOf("tool:") === 0) {
            rows.push({
                seq: seq++,
                turn: turn,
                time: now(),
                role: "tool",
                name: step.action.slice(5),
                arguments: step.args && Object.keys(step.args).length > 0 ? step.args : { raw: step.detail },
                result: scrubLinks(String(step.observation || "").slice(0, 1500)),
            });
        }
    }
    rows.push({ seq: seq++, turn: turn, time: now(), role: "assistant", content: scrubLinks(answer) });
    const body = rows.map((r) => JSON.stringify(r)).join("\n");
    fs_1.default.writeFileSync(tracePath, body, "utf8");
}
/** 命令行用法说明 */
function usage() {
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
async function main() {
    const argv = process.argv.slice(2);
    const command = argv[0] || "chat";
    if (command === "chat") {
        await (0, chat_1.startChat)();
        return;
    }
    if (command === "help" || command === "-h" || command === "--help") {
        usage();
        return;
    }
    // 以下命令都需要 .env 里的配置
    const runtime = (0, runtime_1.createRuntime)();
    if (command === "ask") {
        const fromArgs = argv.slice(1).join(" ").trim();
        const question = fromArgs || readStdin().trim();
        if (!question) {
            console.error("缺少问题：node dist/cli.js ask \"你的问题\"，或通过标准输入传入");
            process.exitCode = 1;
            return;
        }
        const result = await (0, agent_loop_1.runAgentLoop)(runtime.session, question, {
            maxSteps: resolveMaxSteps(),
            onStep: () => {
                /* 静默：只在标准输出打印最终答案，便于脚本与评测读取 */
            },
        });
        if (result.ok) {
            process.stdout.write(plainAnswer(result.answer) + "\n");
            return;
        }
        console.error(result.reason || "未能得到答案");
        process.exitCode = 1;
        return;
    }
    if (command === "bench") {
        const startedAt = Date.now();
        const absoluteDeadline = startedAt + 170000;
        const preprocessDeadline = startedAt + 45000;
        const localMaterial = process.env.BENCH_SELFTEST_LOCAL_MATERIAL === "1";
        const preflight = async (fn, cap) => {
            try {
                return await (0, deadline_1.within)(fn, Math.min(cap, preprocessDeadline - Date.now()), "题面预处理");
            }
            catch {
                return undefined;
            }
        };
        process.env.HARNESS_BENCH_MODE = "1";
        try {
            const benchDebugPath = path_1.default.join(process.env.TEMP || process.env.TMP || ".", "hb-bench-argv.jsonl");
            fs_1.default.appendFileSync(benchDebugPath, JSON.stringify({
                at: new Date().toISOString(),
                argv: process.argv.map((arg, index) => process.argv[index - 1] === "--key" ? "[REDACTED]" : arg),
                imageEnvKeys: Object.keys(process.env).filter((key) => /IMAGE|ATTACH|MEDIA|FILE|INPUT/i.test(key)),
            }) + "\n", "utf8");
        }
        catch {
            /* 调试留档失败不影响评测 */
        }
        let baseUrl = "";
        let apiKey = "";
        let model = "";
        let prompt = "";
        for (let i = 1; i < argv.length; i++) {
            const item = argv[i];
            if (item === "--baseurl") {
                baseUrl = argv[i + 1] || "";
                i++;
            }
            else if (item === "--key") {
                apiKey = argv[i + 1] || "";
                i++;
            }
            else if (item === "--model") {
                model = argv[i + 1] || "";
                i++;
            }
            else if (item === "prompt" || item === "--prompt") {
                prompt = item === "--prompt" ? argv[i + 1] || "" : argv.slice(i + 1).join(" ");
                break;
            }
        }
        const stdinInput = decodeBenchInput(readStdin());
        diagLog("bench args parsed: argvPromptLen=" + prompt.length + " stdinPromptLen=" + stdinInput.prompt.length + " baseurl=" + (baseUrl ? "yes" : "no") + " key=" + (apiKey ? "yes" : "no"));
        if (!prompt)
            prompt = stdinInput.prompt;
        const originalPrompt = prompt;
        const envImage = String(process.env.INPUT_IMAGE || process.env.IMAGE_URL || "").trim();
        if (envImage)
            stdinInput.imageUrls.push(envImage);
        const attachments = [];
        const seenImageUrls = new Set(stdinInput.imageUrls);
        for (const localImage of stdinInput.localImages) {
            try {
                const attachment = await preflight(() => (0, ocr_1.localImageToAttachment)(localImage, "附件图片"), 10000);
                if (attachment)
                    attachments.push(attachment);
                const ocrText = (await preflight(() => (0, ocr_1.ocrImageFile)(localImage), 15000) || "").trim();
                if (ocrText)
                    prompt += "\n【附件图片文字（OCR 识别，可能有少量错字）】\n" + ocrText;
            }
            catch {
                /* OCR 失败不阻断题面提交 */
            }
            finally {
                try {
                    if (stdinInput.temporaryImages.includes(localImage))
                        fs_1.default.unlinkSync(localImage);
                }
                catch {
                    /* 临时文件清理失败可忽略 */
                }
            }
        }
        for (const imageUrl of stdinInput.imageUrls) {
            const attachment = await preflight(() => (0, ocr_1.imageUrlToAttachment)(imageUrl, "附件图片"), 12000);
            if (attachment)
                attachments.push(attachment);
            prompt += "\n![附件图片](" + imageUrl + ")";
        }
        const markdownImageUrls = [];
        const markdownImageRe = /!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g;
        let markdownImageMatch;
        while ((markdownImageMatch = markdownImageRe.exec(prompt)) !== null) {
            markdownImageUrls.push({ alt: markdownImageMatch[1] || "附件图片", url: markdownImageMatch[2] });
        }
        for (const image of markdownImageUrls) {
            if (seenImageUrls.has(image.url))
                continue;
            seenImageUrls.add(image.url);
            const attachment = await preflight(() => (0, ocr_1.imageUrlToAttachment)(image.url, image.alt), 12000);
            if (attachment)
                attachments.push(attachment);
        }
        // Bench 模式不写死搜索后端：沿用 .env / 环境变量里的 SEARCH_BACKENDS 与搜索 Key。
        // Runner 注入的模型地址、Key 和模型名只在下方覆盖，与搜索配置互不影响。
        // 题目里的“索引卡/索引图”附件是图片，模型看不见，先把图上的字读出来塞回题干
        if (prompt.indexOf("![") >= 0) {
            try {
                prompt = await preflight(() => (0, ocr_1.inlineImageText)(prompt), 15000) || prompt;
            }
            catch {
                /* OCR 失败就保留原题面，不影响评测提交 */
            }
        }
        // Bench 只允许使用 Runner 下发的模型凭据，不回退本地 .env 的第三方模型配置。
        // 凭据有两种下发方式：
        //   (1) bench-agent.cmd 走命令行 --baseurl/--key/--model；
        //   (2) 官方 harness-agent.exe 把 --baseurl/--key/--model 转成 LLM_* 环境变量，argv 只剩 bench。
        // 当命令行没给值时，必须保留环境变量里已有的值（ Runner 注入的），不能用空串覆盖，
        // 否则模型调用拿不到凭据，Runner 预检会判定“未验证模型链路”。
        if (baseUrl)
            process.env.LLM_BASE_URL = baseUrl;
        if (apiKey)
            process.env.LLM_API_KEY = apiKey;
        if (model)
            process.env.LLM_MODEL = model;
        // Bench 沿用本地可用的搜索后端与搜索 Key（360 / Bing 并行融合），
        // 360 对中文站点（知乎/微博/抖音/新闻）召回更稳，Bing 作为补充。
        // 只覆盖 Runner 下发的模型凭据，不隔离本地搜索配置，也不强制退化成单一 Bing。
        if (!process.env.SEARCH_BACKENDS) {
            process.env.SEARCH_BACKENDS = "deepseek,bing,so,sogou,toutiao,baidu";
        }
        if (/(?:was not the company|not the company|except the company|不是.{0,12}公司|并非.{0,12}公司|除了.{0,12}公司)/i.test(prompt)) {
            prompt += "\n\n[作答提醒：题面包含排除条件。请先单独确认被排除的公司/对象是谁，绝不能检索它或把它当作答案主体；再根据其余线索确定题目真正问的主体后作答。]";
        }
        (0, search_1.registerBenchPlatformAllowedHosts)(prompt);
        (0, deepseek_1.setDeepSeekOriginalQuestion)(prompt.replace(/!\[[^\]]*\]\([^)]*\)/g, " "));
        // 独立视觉模型前端：OCR 只能读图中文字，遇到无字建筑/人物/物体时需要 VLM 直接看图。
        // 未配置 VLM 时不发额外请求，保持原有行为不变。
        const mentionsImage = /!\[|\b(?:image|photo|picture)\b|图片|图中|照片/i.test(prompt);
        if (attachments.length > 0 && (0, vlm_1.isVlmConfigured)()) {
            const maxImages = Math.max(1, Math.min(Number(process.env.VISION_MAX_IMAGES) || 2, 4));
            const blocks = [];
            for (const attachment of attachments.slice(0, maxImages)) {
                const block = await preflight(() => (0, vlm_1.describeImageWithVlm)(attachment, prompt), 25000);
                if (block)
                    blocks.push(block);
            }
            if (blocks.length > 0) {
                prompt += "\n\n" + blocks.join("\n\n");
            }
            diagLog("vision vlm called attachments=" + attachments.length + " blocks=" + blocks.length);
        }
        else if (attachments.length === 0 && mentionsImage) {
            diagLog("bench prompt mentions image but no image attachment/URL was received");
        }
        // 含排除条件/否定约束的多跳题：先做一次独立结构化检索规划，
        // 明确被排除对象与目标线索，避免模型把排除项当主体。
        (0, query_planner_1.setActiveBenchSearchPlan)(null);
        if (!localMaterial && prompt.length > 200 &&
            !/markdown\s*表格|一整个.{0,6}表格/i.test(prompt) &&
            /(?:was not|not the company|except|excluding|other than|不是|并非|除了|排除)/i.test(prompt)) {
            const plan = await preflight(() => (0, query_planner_1.planBenchSearch)(prompt), 15000);
            if (plan) {
                (0, query_planner_1.setActiveBenchSearchPlan)(plan);
                prompt += "\n\n" + (0, query_planner_1.formatBenchSearchPlan)(plan);
                diagLog("bench search plan applied excluded=" + plan.excluded_entities.join(",") + " queries=" + plan.queries.length);
                // 先用规划检索词自动预检索，把最相关的官方结果直接放进上下文。
                // 这样即使主模型后续换了方向，也已经看到关键证据；不依赖某个具体题目的答案。
                try {
                    const searchTool = (0, tools_1.getTool)("web_search");
                    if (searchTool && plan.queries.length > 0) {
                        const snippets = [];
                        for (const query of plan.queries.slice(0, 3)) {
                            const searchResult = await preflight(() => searchTool.run({ query, limit: 5 }), 10000);
                            if (searchResult && searchResult.ok && searchResult.content) {
                                snippets.push("▸ 检索词：" + query + "\n" + searchResult.content.slice(0, 4200));
                            }
                        }
                        if (snippets.length > 0) {
                            prompt += "\n\n【自动预检索证据（来自上述规划检索词，请优先据此作答）】\n" + snippets.join("\n\n");
                            diagLog("bench presearch used queries=" + snippets.length);
                        }
                    }
                }
                catch {
                    /* 预检索失败不阻断主流程 */
                }
            }
            else {
                diagLog("bench search plan failed or empty");
            }
        }
        const steps = [];
        diagLog("attachments ready count=" + attachments.length + "; calling runAgentLoop");
        const result = await (0, agent_loop_1.runAgentLoop)(runtime.session, prompt, {
            maxSteps: 36,
            profile: "bench",
            attachments,
            deadlineMs: Math.min(startedAt + 165000, absoluteDeadline - 5000),
            onStep: (step) => steps.push(step),
        });
        diagLog("runAgentLoop finished ok=" + result.ok + " steps=" + steps.length);
        let answer = result.ok
            ? result.answer
            : (0, bench_answer_1.fallbackAnswerFromSteps)(steps, originalPrompt) || "未能获取直接答案";
        if (/precise title|exact title|精确标题|准确标题|标题是什么/i.test(originalPrompt) && !/同时|分别|以及|and (?:the )?(?:author|date|year)|JSON|表格/i.test(originalPrompt)) {
            answer = (0, bench_answer_1.normalizeTitleAnswer)(answer);
        }
        // 官网名录类整表题：如果工具已经抓到完整 Markdown 表格（≥10 行），
        // 直接采用工具原始表格，防止模型把“官网未注明”改写成记忆里的通用开放时间或删行。
        if (!localMaterial && /markdown\s*表格|一整个.{0,6}表格|完整.{0,6}表格/i.test(originalPrompt) && /名录|名单|收录|目录|directory|所有.{0,12}(?:单位|机构|博物馆)/i.test(originalPrompt) && /地址|address/i.test(originalPrompt) && /开放时间|营业时间|参观时间|opening hours|visiting hours/i.test(originalPrompt)) {
            let bestTable = steps.filter(step => step.action === "tool:web_fetch" && step.ok).map(step => (0, bench_answer_1.verifiedDirectoryTable)(originalPrompt, step.observation)).find(Boolean) || null;
            if (!bestTable && !steps.some(step => step.action === "tool:web_fetch" && /【自动抓取分页名录完成】/.test(step.observation))) {
                const attempted = steps.filter(step => { var _a; return step.action === "tool:web_fetch" && ((_a = step.args) === null || _a === void 0 ? void 0 : _a.all_pages); });
                // One fallback only; never launch a third identical crawl after two attempts.
                const ranked = (0, all_pages_utils_1.rankAllPagesRetryCandidates)(steps, 2).filter(url => attempted.filter(step => { var _a; return ((_a = step.args) === null || _a === void 0 ? void 0 : _a.url) === url; }).length < 2);
                const fetchTool = (0, tools_1.getTool)("web_fetch");
                if (fetchTool && ranked.length && absoluteDeadline - Date.now() > 5000) {
                    const url = ranked[0];
                    try {
                        const budget = Math.min(70000, absoluteDeadline - Date.now() - 2000);
                        const res = await (0, deadline_1.within)(() => fetchTool.run({ url, all_pages: true, __deadlineMs: Date.now() + budget - 1000 }), budget, "all_pages retry");
                        steps.push({ index: steps.length, thought: "", action: "tool:web_fetch", detail: url, args: { url, all_pages: true }, observation: res.ok ? res.content : res.error || res.content, ok: res.ok });
                        if (res.ok)
                            bestTable = (0, bench_answer_1.verifiedDirectoryTable)(originalPrompt, res.content);
                    }
                    catch { /* preserve model answer, never invent rows */ }
                }
            }
            if (bestTable)
                answer = bestTable;
        }
        const normalizedAnswer = normalizeBenchAnswer(prompt, answer);
        let submittedAnswer = firstLineAnswer(normalizedAnswer, originalPrompt);
        const explicitUncertainty = /无法确定|无法判断|信息不足|歧义|不能唯一/i.test(originalPrompt) && /无法确定|无法判断|信息不足|不能唯一/i.test(normalizedAnswer);
        if ((0, bench_answer_1.isInvalidBenchAnswer)(submittedAnswer) && !explicitUncertainty) {
            submittedAnswer =
                firstLineAnswer((0, bench_answer_1.fallbackAnswerFromSteps)(steps, originalPrompt), originalPrompt) || submittedAnswer ||
                    (/无法确定|无法确认|信息不足|证据不足/.test(normalizedAnswer) ? normalizedAnswer.trim() : "未能获取直接答案");
        }
        const tracePath = path_1.default.resolve(process.cwd(), "trace.jsonl");
        try {
            writeTrace(tracePath, prompt, steps, submittedAnswer);
        }
        catch (err) {
            process.stderr.write("轨迹写入失败：" + String((err && err.message) || err) + "\n");
        }
        const payload = { answer: submittedAnswer, outputs: [], trace: tracePath };
        // 自检留档：把每道题的题面与本机答案追加到一个固定文件，便于离线复盘错题。
        // 评测平台不提供分项明细，只能靠自己留证据；不含任何凭证。
        try {
            const selfCheck = path_1.default.join(process.env.TEMP || process.env.TMP || ".", "hb-selfcheck.jsonl");
            const record = {
                at: new Date().toISOString(),
                steps: steps.length,
                prompt: prompt,
                answer: submittedAnswer,
                proxy: {
                    https: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
                    http: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
                    noProxy: Boolean(process.env.NO_PROXY || process.env.no_proxy),
                    extraCaCert: Boolean(process.env.NODE_EXTRA_CA_CERTS),
                    sslCertFile: Boolean(process.env.SSL_CERT_FILE),
                    requestsCaBundle: Boolean(process.env.REQUESTS_CA_BUNDLE),
                    curlCaBundle: Boolean(process.env.CURL_CA_BUNDLE),
                },
            };
            fs_1.default.appendFileSync(selfCheck, JSON.stringify(record) + "\n", "utf8");
        }
        catch {
            /* 留档失败不影响评测提交 */
        }
        const output = "<hb_result>\n" + asciiJson(payload) + "\n</hb_result>\n";
        // 输出刷完后显式退出，避免被超时工具遗留的 HTTP 连接拖住进程（Runner 会等进程退出）。
        process.stdout.write(output, () => process.exit(0));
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
        if (!limit || limit < 1)
            limit = 5;
        const tool = (0, tools_1.getTool)("web_search");
        if (!tool) {
            console.error("未找到 web_search 工具");
            process.exitCode = 1;
            return;
        }
        const result = await tool.run({ query: query, limit: limit });
        console.log(result.ok ? result.content : "检索失败：" + (result.error || "未知错误"));
        if (!result.ok)
            process.exitCode = 1;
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
        if (!limit || limit < 1)
            limit = 5;
        const items = await (0, image_search_1.searchImages)(keyword, limit);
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
        const file = await (0, image_open_1.downloadImage)(url);
        (0, image_open_1.openWithSystem)(file);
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
        const tool = (0, tools_1.getTool)("web_fetch");
        if (!tool) {
            console.error("未找到 web_fetch 工具");
            process.exitCode = 1;
            return;
        }
        const fetchArgs = { url: url };
        for (let i = 2; i < argv.length; i++) {
            if (argv[i] === "--keyword" && argv[i + 1]) {
                fetchArgs.keyword = argv[i + 1];
                i++;
            }
            else if (argv[i] === "--date-range" && argv[i + 1]) {
                fetchArgs.date_range = argv[i + 1];
                i++;
            }
            else if (argv[i] === "--offset" && argv[i + 1]) {
                fetchArgs.offset = Number(argv[i + 1]);
                i++;
            }
            else if (argv[i] === "--all-pages") {
                fetchArgs.all_pages = true;
            }
        }
        const result = await tool.run(fetchArgs);
        console.log(result.ok ? result.content : "抓取失败：" + (result.error || "未知错误"));
        if (!result.ok)
            process.exitCode = 1;
        return;
    }
    console.error("未知命令：" + command);
    usage();
    process.exitCode = 1;
}
main().catch((err) => {
    console.error("启动失败：" + String((err && err.message) || err));
    process.exit(1);
});
