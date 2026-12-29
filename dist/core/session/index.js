"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Session = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
class Session {
    constructor(id) {
        this.messages = [];
        this.id = id || "sess-" + Date.now().toString(36);
        const dir = path_1.default.join(process.cwd(), "traces");
        this.tracePath = path_1.default.join(dir, this.id + ".jsonl");
        try {
            fs_1.default.mkdirSync(dir, { recursive: true });
            if (!fs_1.default.existsSync(this.tracePath)) {
                fs_1.default.writeFileSync(this.tracePath, "", "utf8");
            }
        }
        catch {
            // 目录不可写（例如只读文件系统）时不影响主流程
        }
    }
    /** 追加一条消息，同时写入轨迹文件 */
    addMessage(role, content, meta) {
        const record = {
            role,
            content,
            at: new Date().toISOString(),
            toolCallId: meta === null || meta === void 0 ? void 0 : meta.toolCallId,
            toolName: meta === null || meta === void 0 ? void 0 : meta.toolName,
            toolCalls: meta === null || meta === void 0 ? void 0 : meta.toolCalls,
            reasoningContent: meta === null || meta === void 0 ? void 0 : meta.reasoningContent,
        };
        this.messages.push(record);
        try {
            fs_1.default.appendFileSync(this.tracePath, JSON.stringify(record) + "\n", "utf8");
        }
        catch {
            // 轨迹写入失败不影响对话
        }
    }
    /** 清空当前会话上下文（轨迹文件是追加写，不受影响，仍可复现） */
    reset() {
        this.messages = [];
    }
    /** 当前消息条数 */
    size() {
        return this.messages.length;
    }
    /** 取全部历史（返回副本，外部改动不影响内部状态） */
    getHistory() {
        return this.messages.slice();
    }
    /** 取消息正文，供发给大模型的 messages 使用 */
    getMessages() {
        return this.messages.map((m) => ({
            role: m.role,
            content: m.content,
            toolCallId: m.toolCallId,
            toolName: m.toolName,
            toolCalls: m.toolCalls,
            reasoningContent: m.reasoningContent,
        }));
    }
}
exports.Session = Session;
