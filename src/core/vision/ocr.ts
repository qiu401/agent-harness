import fs from "fs";
import os from "os";
import path from "path";
import fetch from "node-fetch";
import { execFile } from "child_process";
import { proxyAgentForUrl } from "../proxy";

/**
 * 图片文字识别（OCR）。
 * 评测题里经常带“索引卡/索引图”附件，题目要求的信息只画在图上；
 * 不把图上的字读出来，模型只能靠猜，同一道题每次给出的答案都不一样。
 * 这里用 Windows 自带的 OCR 引擎（离线，不联网、不调外部服务）。
 */

/** Windows OCR 会把中文逐字分开，这里把 CJK 字符之间的空格收回去 */
export function normalizeOcrText(text: string): string {
  let out = String(text || "");
  // 连续的中文字符 + 空格交替 → 去掉空格
  const cjk = "\\u3400-\\u4dbf\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef";
  const pattern = new RegExp("(?<=[" + cjk + "])[ \\t]+(?=[" + cjk + "])", "g");
  out = out.replace(pattern, "");
  // OCR 常把冒号、逗号识别成全角/半角混用，统一成半角冒号方便模型读
  out = out.replace(/[：]/g, ": ");
  out = out.replace(/[ \t]{2,}/g, " ");
  return out.trim();
}

function ocrScriptPath(): string {
  // dist 目录与 src 目录层级不同，两个位置都试一下
  const candidates = [
    path.resolve(__dirname, "../../../scripts/ocr.ps1"),
    path.resolve(__dirname, "../../scripts/ocr.ps1"),
    path.resolve(process.cwd(), "scripts/ocr.ps1"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return "";
}

/** 对本地图片文件做 OCR，返回识别出的文本；失败返回空串 */
export async function ocrImageFile(filePath: string): Promise<string> {
  const script = ocrScriptPath();
  if (!script) return "";
  if (process.platform !== "win32") return "";

  return new Promise<string>((resolve) => {
    const ps = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : "powershell.exe";
    execFile(
      ps,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, filePath],
      { timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
      (err, stdout) => {
        if (err && !stdout) {
          resolve("");
          return;
        }
        resolve(normalizeOcrText(stdout || ""));
      }
    );
  });
}

/** 下载图片到临时文件后 OCR */
export async function ocrImageUrl(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      agent: proxyAgentForUrl(url),
      timeout: 30000,
    } as any);
    if (!res.ok) return "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) return "";
    const ext = /\.png(\?|$)/i.test(url) ? ".png" : ".jpg";
    const tmp = path.join(os.tmpdir(), "ocr-src-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ext);
    fs.writeFileSync(tmp, buf);
    try {
      return await ocrImageFile(tmp);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 临时文件清理失败可忽略 */
      }
    }
  } catch {
    return "";
  }
}

/**
 * 把 prompt 里的 Markdown 图片链接替换成“可读的文字说明”，
 * 让只能读文本的模型也能拿到图上的信息。
 */
export async function inlineImageText(prompt: string): Promise<string> {
  const re = /!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g;
  const matches: { raw: string; alt: string; url: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt)) !== null) {
    matches.push({ raw: m[0], alt: m[1] || "附件", url: m[2] });
  }
  if (matches.length === 0) return prompt;

  let out = prompt;
  for (let i = 0; i < matches.length; i++) {
    const item = matches[i];
    const text = await ocrImageUrl(item.url);
    const replacement = text
      ? "【" + item.alt + " 的图片文字（OCR 识别，可能有少量错字）】\n" + text
      : "【" + item.alt + " 为图片，OCR 未能识别出文字，请以题干其他线索为准】";
    out = out.replace(item.raw, replacement);
  }
  return out;
}
