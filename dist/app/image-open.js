"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.openWithSystem = exports.downloadImage = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const node_fetch_1 = __importDefault(require("node-fetch"));
const child_process_1 = require("child_process");
const proxy_1 = require("../core/proxy");
/**
 * 图片落地与打开
 * 终端里显示图片受终端类型限制，最稳的做法是：下载到本地 images/ 目录，
 * 再调用系统默认看图器直接弹窗显示（Windows 照片 / macOS 预览 / Linux 图片查看器）。
 */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
/** 根据 content-type 或 URL 后缀推断扩展名 */
function pickExtension(contentType, url) {
    const ct = (contentType || "").toLowerCase();
    if (ct.indexOf("png") !== -1)
        return ".png";
    if (ct.indexOf("webp") !== -1)
        return ".webp";
    if (ct.indexOf("gif") !== -1)
        return ".gif";
    if (ct.indexOf("svg") !== -1)
        return ".svg";
    if (ct.indexOf("bmp") !== -1)
        return ".bmp";
    const matched = /\.(jpg|jpeg|png|webp|gif|svg|bmp)(?:\?|$)/i.exec(url);
    if (matched)
        return "." + matched[1].toLowerCase().replace("jpeg", "jpg");
    return ".jpg";
}
/** 下载图片到本地 images/ 目录，返回文件绝对路径 */
async function downloadImage(url, dir) {
    const res = await (0, node_fetch_1.default)(url, {
        headers: { "User-Agent": UA, Referer: url },
        timeout: 20000,
        agent: (0, proxy_1.proxyAgentForUrl)(url),
    });
    if (!res.ok) {
        throw new Error("下载图片失败：HTTP " + res.status);
    }
    const buffer = await res.buffer();
    if (buffer.length === 0) {
        throw new Error("下载到的图片内容为空");
    }
    const targetDir = dir || path_1.default.join(process.cwd(), "images");
    fs_1.default.mkdirSync(targetDir, { recursive: true });
    const ext = pickExtension(res.headers.get("content-type") || "", url);
    const name = "img-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ext;
    const file = path_1.default.join(targetDir, name);
    fs_1.default.writeFileSync(file, buffer);
    return path_1.default.resolve(file);
}
exports.downloadImage = downloadImage;
/** 调用系统默认看图器打开文件（不阻塞当前的终端会话） */
function openWithSystem(file) {
    // Bench / Runner 是无头评测环境：禁止调用系统看图器弹子窗口，避免产生未受评测管理的子进程。
    if (process.env.HARNESS_BENCH_MODE === "1")
        return;
    const target = path_1.default.resolve(file);
    const commands = [];
    if (process.platform === "win32") {
        commands.push({ cmd: "cmd", args: ["/c", "start", "", target] });
    }
    else if (process.platform === "darwin") {
        commands.push({ cmd: "open", args: [target] });
    }
    else {
        commands.push({ cmd: "xdg-open", args: [target] });
        commands.push({ cmd: "eog", args: [target] });
    }
    for (const item of commands) {
        try {
            const child = (0, child_process_1.spawn)(item.cmd, item.args, { detached: true, stdio: "ignore" });
            // 命令不存在时 spawn 会异步抛 error，必须接住，否则整个进程会崩
            child.on("error", () => {
                // 忽略：交给下一种打开方式
            });
            child.unref();
            return;
        }
        catch {
            // 尝试下一种打开方式
        }
    }
    throw new Error("没有找到可用的图片查看器");
}
exports.openWithSystem = openWithSystem;
