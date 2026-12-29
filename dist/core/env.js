"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadEnv = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
/**
 * 极简 .env 加载器
 * 从当前工作目录读取 .env，把 KEY=VALUE 写入 process.env（已存在的变量不覆盖）。
 * 支持 # 注释、空行、值两侧引号。
 */
function loadEnv(file) {
    const target = file || path_1.default.join(process.cwd(), ".env");
    if (!fs_1.default.existsSync(target)) {
        console.warn("[env] 未找到 " + target + "，将只使用系统环境变量");
        return;
    }
    const content = fs_1.default.readFileSync(target, "utf8");
    for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.charAt(0) === "#")
            continue;
        const eq = trimmed.indexOf("=");
        if (eq === -1)
            continue;
        const key = trimmed.slice(0, eq).trim();
        let value = trimmed.slice(eq + 1).trim();
        if (!key)
            continue;
        const first = value.charAt(0);
        if (value.length >= 2 && (first === '"' || first === "'") && value.charAt(value.length - 1) === first) {
            value = value.slice(1, -1);
        }
        if (!(key in process.env)) {
            process.env[key] = value;
        }
    }
}
exports.loadEnv = loadEnv;
