"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readImageTool = void 0;
const ocr_1 = require("../vision/ocr");
const chart_1 = require("../vision/chart");
/**
 * 网页图片文字识别（OCR）。
 * 榜单截图、粉丝互动榜、个人主页信息卡、图表标注等常以图片形式给出，
 * web_fetch 只能拿到图片链接、读不到图上文字；此工具下载图片并用 Windows 自带离线 OCR 识别，
 * 让只能读文本的模型也能拿到图上的文字信息。
 */
exports.readImageTool = {
    name: "read_image",
    description: "读取网页图片上的文字（OCR），并自动分析蓝/橙双折线对比图。当 web_fetch 返回的是图片链接、或题目要的信息（榜单昵称、主页资料卡、图表标注、截图文字）在图片里时用它。传入图片 URL，返回识别出的文字；如果是实验对比折线图（如比较两条曲线在各 epoch 的高低），还会返回两条曲线在各整数横坐标谁高谁低的像素分析结果。",
    parameters: {
        url: "要识别的图片 URL（http/https 直链，通常是 web_fetch 返回的图片链接）",
        hint: "可选。要找的关键词（如昵称、年龄、所在地），OCR 会围绕它保留上下文",
        x_max: "可选。只有明确知道整张图横轴的实际最大值时才填写（如图中横轴从 0 到 30 就填 30）；不要填题目要求的比较范围（如“前 10 个 epoch”里的 10），不填时工具会从坐标轴刻度/曲线拐点自动推断",
    },
    async run(args) {
        const url = String(args.url || "").trim().replace(/^http:\/\//i, "https://");
        if (!/^https?:\/\//i.test(url)) {
            return { ok: false, content: "", error: "url 必须是 http/https 图片直链" };
        }
        const text = await (0, ocr_1.ocrImageUrl)(url);
        const xMaxOverride = Number(args.x_max) > 0 ? Number(args.x_max) : undefined;
        const chart = await (0, chart_1.compareChartFromUrl)(url, text, xMaxOverride);
        if (!text && !chart) {
            return {
                ok: false,
                content: "",
                error: "未能从该图片识别出文字或曲线数据（可能是图片无法下载、需登录、或图片不含文字）。",
            };
        }
        let out = text || "";
        const hint = String(args.hint || "").trim();
        if (hint && out) {
            // 围绕 hint 关键词保留上下文，避免长图把关键信息淹没
            const kws = hint.split(/\s+/).filter((k) => k.length >= 1);
            const lines = out.split(/\r?\n/);
            const picked = lines.filter((l) => kws.some((k) => l.toLowerCase().indexOf(k.toLowerCase()) >= 0));
            if (picked.length > 0) {
                out = "【围绕「" + hint + "」的相关行】\n" + picked.slice(0, 40).join("\n") + "\n\n【完整 OCR 文本】\n" + out;
            }
        }
        let content = "【图片 OCR 识别结果】" + url + "\n" + (text ? out : "(未识别出文字)");
        if (chart) {
            content += "\n\n【折线图像素分析：" + (chart.confidence === "high" ? "置信度较高" : "置信度较低，请结合坐标轴核对") + "】\n" + chart.summary;
        }
        return { ok: true, content };
    },
};
