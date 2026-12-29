"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.inlineImageText = exports.ocrImageUrl = exports.localImageToAttachment = exports.imageUrlToAttachment = exports.ocrImageFile = exports.normalizeOcrText = void 0;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const node_fetch_1 = __importDefault(require("node-fetch"));
const child_process_1 = require("child_process");
const proxy_1 = require("../proxy");
const network_audit_1 = require("../network-audit");
/**
 * 图片文字识别（OCR）。
 * 评测题里经常带“索引卡/索引图”附件，题目要求的信息只画在图上；
 * 不把图上的字读出来，模型只能靠猜，同一道题每次给出的答案都不一样。
 * 这里用 Windows 自带的 OCR 引擎（离线，不联网、不调外部服务）。
 */
/** Windows OCR 会把中文逐字分开，这里把 CJK 字符之间的空格收回去 */
function normalizeOcrText(text) {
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
exports.normalizeOcrText = normalizeOcrText;
function ocrScriptPath() {
    // dist 目录与 src 目录层级不同，两个位置都试一下
    const candidates = [
        path_1.default.resolve(__dirname, "../../../scripts/ocr.ps1"),
        path_1.default.resolve(__dirname, "../../scripts/ocr.ps1"),
        path_1.default.resolve(process.cwd(), "scripts/ocr.ps1"),
    ];
    for (const p of candidates) {
        if (fs_1.default.existsSync(p))
            return p;
    }
    return "";
}
/** 对本地图片文件做 OCR，返回识别出的文本；失败返回空串 */
async function ocrImageFile(filePath) {
    const script = ocrScriptPath();
    if (!script)
        return "";
    if (process.platform !== "win32")
        return "";
    return new Promise((resolve) => {
        const ps = process.env.SystemRoot
            ? path_1.default.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
            : "powershell.exe";
        (0, child_process_1.execFile)(ps, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, filePath], { timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (err, stdout) => {
            if (err && !stdout) {
                resolve("");
                return;
            }
            resolve(normalizeOcrText(stdout || ""));
        });
    });
}
exports.ocrImageFile = ocrImageFile;
/** Bench 代理要求所有外联都是 HTTPS，图片直链常见 http:// 统一升级避免触发明文连接校验失败 */
function normalizeHttpsUrl(raw) {
    return String(raw || "").trim().replace(/^http:\/\//i, "https://");
}
function mediaTypeFromUrl(url, contentType) {
    const ct = String(contentType || "").toLowerCase().split(";")[0].trim();
    if (/^image\/[a-z0-9.+-]+$/.test(ct))
        return ct;
    if (/\.png(\?|$)/i.test(url))
        return "image/png";
    if (/\.gif(\?|$)/i.test(url))
        return "image/gif";
    if (/\.webp(\?|$)/i.test(url))
        return "image/webp";
    return "image/jpeg";
}
/** 读取图片并转成 base64 data URL，供支持视觉的模型直接查看附件；失败返回 null。 */
async function imageUrlToAttachment(rawUrl, alt) {
    const url = normalizeHttpsUrl(rawUrl);
    const proxyAgent = (0, proxy_1.proxyAgentForUrl)(url, "image-attachment");
    const started = Date.now();
    try {
        const res = await (0, node_fetch_1.default)(url, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
            timeout: 30000,
            agent: proxyAgent,
        });
        (0, network_audit_1.recordNetworkAudit)("image-attachment", {
            url,
            method: "GET",
            status: res.status,
            ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
            durationMs: Date.now() - started,
        });
        if (!res.ok)
            return null;
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length < 100 || buffer.length > 4 * 1024 * 1024)
            return null;
        const mediaType = mediaTypeFromUrl(url, String(res.headers.get("content-type") || ""));
        return { mediaType, dataUrl: "data:" + mediaType + ";base64," + buffer.toString("base64"), alt };
    }
    catch (err) {
        (0, network_audit_1.recordNetworkAudit)("image-attachment", {
            url,
            method: "GET",
            ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
            durationMs: Date.now() - started,
            ...(0, network_audit_1.auditError)(err),
            note: "image attachment failed",
        });
        return null;
    }
}
exports.imageUrlToAttachment = imageUrlToAttachment;
/** 读取本地图片并转成 base64 data URL；失败返回 null。 */
async function localImageToAttachment(filePath, alt) {
    try {
        const buffer = fs_1.default.readFileSync(filePath);
        if (buffer.length < 100 || buffer.length > 4 * 1024 * 1024)
            return null;
        const mediaType = mediaTypeFromUrl(filePath, "");
        return { mediaType, dataUrl: "data:" + mediaType + ";base64," + buffer.toString("base64"), alt };
    }
    catch {
        return null;
    }
}
exports.localImageToAttachment = localImageToAttachment;
/** 下载图片到临时文件后 OCR */
async function ocrImageUrl(rawUrl) {
    const url = normalizeHttpsUrl(rawUrl);
    // 图床（微博 wx*.sinaimg.cn 等）常有两种拦截：
    // 1) 机房代理 IP 直接 403；2) 直连时自签名证书导致 TLS 校验失败。
    // 因此按「带 Referer 直连(忽略证书) → 带 Referer 走代理」的顺序尝试，取第一个成功且是图片的响应。
    const headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    };
    try {
        const host = new URL(url).hostname.toLowerCase();
        if (/sinaimg\.cn|weibo|\.cdn|img\./.test(host))
            headers.Referer = "https://weibo.com/";
    }
    catch {
        /* URL 解析失败就按无 Referer 处理 */
    }
    // 图床缩略图路径（middle/thumbnail/small/mw2000 等）OCR 几乎读不出中文：
    // 先按原图 URL 试，读不到文字时把尺寸段换成高清（large/orj360/original）再试。
    const urlVariants = [url];
    try {
        const u = new URL(url);
        urlVariants.push(u.href.replace(/\/(thumbnail|small|middle|square|mw\d+|w\d+)(?=\/)/i, "/large"), u.href.replace(/\/(thumbnail|small|middle|square|mw\d+|w\d+)(?=\/)/i, "/orj360"), u.href.replace(/\/(thumbnail|small|middle|square|mw\d+|w\d+)(?=\/)/i, "/original"));
    }
    catch {
        /* 保持原 URL */
    }
    let buf = null;
    for (const candidate of Array.from(new Set(urlVariants))) {
        const proxyAgent = (0, proxy_1.proxyAgentForUrl)(candidate, "ocr-image");
        const attempts = [{ timeout: 30000, headers, agent: proxyAgent }];
        for (const opts of attempts) {
            const started = Date.now();
            try {
                const res = await (0, node_fetch_1.default)(candidate, opts);
                (0, network_audit_1.recordNetworkAudit)("ocr-image", {
                    url: candidate,
                    method: "GET",
                    status: res.status,
                    ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
                    durationMs: Date.now() - started,
                });
                if (!res.ok)
                    continue;
                const b = Buffer.from(await res.arrayBuffer());
                const ct = String(res.headers.get("content-type") || "");
                // 必须是图片字节：至少有 JPEG/PNG/GIF/WebP 魔数之一，避免把 403 HTML 当图片 OCR
                const isImage = /image\//i.test(ct) ||
                    (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) ||
                    (b.length > 8 && b.slice(1, 4).toString() === "PNG") ||
                    (b.length > 4 && b.slice(0, 3).toString() === "GIF");
                if (isImage && b.length >= 1000) {
                    // 取字节最大的那张：同一图片缩略图(middle, 几十KB)读不出中文，高清(large, 数百KB)才能识别
                    if (!buf || b.length > buf.length)
                        buf = b;
                    break; // 该变体已拿到图片，换下一个变体比较
                }
            }
            catch (err) {
                (0, network_audit_1.recordNetworkAudit)("ocr-image", {
                    url: candidate,
                    method: "GET",
                    ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
                    durationMs: Date.now() - started,
                    ...(0, network_audit_1.auditError)(err),
                    note: "ocr image request failed",
                });
                /* 换下一个通道 */
            }
        }
    }
    if (!buf)
        return "";
    try {
        const ext = /\.png(\?|$)/i.test(url) ? ".png" : ".jpg";
        const tmp = path_1.default.join(os_1.default.tmpdir(), "ocr-src-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ext);
        fs_1.default.writeFileSync(tmp, buf);
        try {
            return await ocrImageFile(tmp);
        }
        finally {
            try {
                fs_1.default.unlinkSync(tmp);
            }
            catch {
                /* 临时文件清理失败可忽略 */
            }
        }
    }
    catch {
        return "";
    }
}
exports.ocrImageUrl = ocrImageUrl;
/**
 * 把 prompt 里的 Markdown 图片链接替换成“可读的文字说明”，
 * 让只能读文本的模型也能拿到图上的信息。
 */
async function inlineImageText(prompt) {
    const re = /!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g;
    const matches = [];
    let m;
    while ((m = re.exec(prompt)) !== null) {
        matches.push({ raw: m[0], alt: m[1] || "附件", url: m[2] });
    }
    if (matches.length === 0)
        return prompt;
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
exports.inlineImageText = inlineImageText;
