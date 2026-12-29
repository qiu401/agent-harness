"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.printImageFile = void 0;
const fs_1 = __importDefault(require("fs"));
const jpeg_js_1 = __importDefault(require("jpeg-js"));
const pngjs_1 = require("pngjs");
/** 解码 PNG / JPEG（其它格式返回 null，安静跳过） */
function decodeImage(file) {
    const ext = (file.split(".").pop() || "").toLowerCase();
    if (ext !== "png" && ext !== "jpg" && ext !== "jpeg")
        return null;
    try {
        const buf = fs_1.default.readFileSync(file);
        if (ext === "png") {
            const png = pngjs_1.PNG.sync.read(buf);
            return { width: png.width, height: png.height, data: png.data };
        }
        const jpg = jpeg_js_1.default.decode(buf, { useTArray: true, formatAsRGBA: true });
        return { width: jpg.width, height: jpg.height, data: jpg.data };
    }
    catch {
        return null;
    }
}
/** 取某点的 RGBA（越界时取边缘像素） */
function pixelAt(img, x, y) {
    const cx = Math.min(Math.max(x, 0), img.width - 1);
    const cy = Math.min(Math.max(y, 0), img.height - 1);
    const offset = (cy * img.width + cx) * 4;
    return [img.data[offset], img.data[offset + 1], img.data[offset + 2], img.data[offset + 3]];
}
/**
 * 把图片文件渲染到终端。
 * @returns 是否渲染成功（终端不支持 / 格式不支持 / 主动关闭时返回 false，调用方可以回退到弹窗）
 */
function printImageFile(file, maxCols) {
    // 允许用环境变量关掉：IMAGE_TERMINAL=off
    if (String(process.env.IMAGE_TERMINAL || "").toLowerCase() === "off")
        return false;
    if (!process.stdout.isTTY)
        return false;
    const img = decodeImage(file);
    if (!img || img.width < 4 || img.height < 4)
        return false;
    const cols = Math.max(8, Math.min(maxCols || 64, (process.stdout.columns || 80) - 4, img.width));
    // 每行字符承载 2 行像素
    const rows = Math.max(1, Math.min(40, Math.round((cols * img.height) / img.width / 2)));
    const out = [];
    for (let r = 0; r < rows; r++) {
        let line = "";
        for (let c = 0; c < cols; c++) {
            const x = Math.floor(((c + 0.5) * img.width) / cols);
            const yTop = Math.floor(((r * 2 + 0.5) * img.height) / (rows * 2));
            const yBottom = Math.floor(((r * 2 + 1.5) * img.height) / (rows * 2));
            const top = pixelAt(img, x, yTop);
            const bottom = pixelAt(img, x, yBottom);
            // 两个像素都接近透明 → 留空
            if (top[3] < 40 && bottom[3] < 40) {
                line += " ";
                continue;
            }
            line +=
                "\x1b[38;2;" + top[0] + ";" + top[1] + ";" + top[2] + "m" +
                    "\x1b[48;2;" + bottom[0] + ";" + bottom[1] + ";" + bottom[2] + "m▀";
        }
        out.push(line + "\x1b[0m");
    }
    process.stdout.write("\n" + out.join("\n") + "\n");
    return true;
}
exports.printImageFile = printImageFile;
