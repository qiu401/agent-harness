import fs from "fs";
import path from "path";

/**
 * 会话：保存本轮对话的消息序列，并落盘为 traces/<id>.jsonl，便于复现与排查。
 * 只负责"记住什么"，不关心界面怎么显示。
 */
export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface MessageAttachment {
  mediaType: string;
  dataUrl: string;
  alt?: string;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: any[];
  /** 思考模式下 assistant 消息附带的推理内容（工具回合必须回传） */
  reasoningContent?: string;
  attachments?: MessageAttachment[];
}

export interface SessionRecord extends ChatMessage {
  at: string;
}

export class Session {
  readonly id: string;
  readonly tracePath: string;
  private messages: SessionRecord[] = [];

  constructor(id?: string) {
    this.id = id || "sess-" + Date.now().toString(36);

    const dir = path.join(process.cwd(), "traces");
    this.tracePath = path.join(dir, this.id + ".jsonl");

    try {
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(this.tracePath)) {
        fs.writeFileSync(this.tracePath, "", "utf8");
      }
    } catch {
      // 目录不可写（例如只读文件系统）时不影响主流程
    }
  }

  /** 追加一条消息，同时写入轨迹文件 */
  addMessage(
    role: ChatRole,
    content: string,
    meta?: { toolCallId?: string; toolName?: string; toolCalls?: any[]; reasoningContent?: string }
  ): void {
    const record: SessionRecord = {
      role,
      content,
      at: new Date().toISOString(),
      toolCallId: meta?.toolCallId,
      toolName: meta?.toolName,
      toolCalls: meta?.toolCalls,
      reasoningContent: meta?.reasoningContent,
    };
    this.messages.push(record);
    try {
      fs.appendFileSync(this.tracePath, JSON.stringify(record) + "\n", "utf8");
    } catch {
      // 轨迹写入失败不影响对话
    }
  }

  /** 清空当前会话上下文（轨迹文件是追加写，不受影响，仍可复现） */
  reset(): void {
    this.messages = [];
  }

  /** 当前消息条数 */
  size(): number {
    return this.messages.length;
  }

  /** 取全部历史（返回副本，外部改动不影响内部状态） */
  getHistory(): SessionRecord[] {
    return this.messages.slice();
  }

  /** 取消息正文，供发给大模型的 messages 使用 */
  getMessages(): ChatMessage[] {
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
