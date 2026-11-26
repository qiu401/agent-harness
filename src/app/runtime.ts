/**
 * app/runtime —— 应用装配层
 *
 * core 只负责"能力"：llm 会决策、agent-loop 会循环、tools 会抓网页。
 * 但"把哪些能力装成一个程序、用哪个模型、步数上限多少"属于应用层的事。
 * 这一层就是那个装配点：cli 和 chat 都从这里拿一个装配好的 agent，
 * 以后要换成 TUI 或 Web 界面，改这里就行，core 一行都不用动。
 */
import { Agent } from "../core/agent";

export interface RuntimeOptions {
  /** 单次任务最多循环几步，不传由 Agent 用自己的默认值 */
  maxSteps?: number;
}

export interface Runtime {
  /** 装配好的 agent，界面层直接调用它的 run() */
  agent: Agent;
  /** 一段人类可读的运行时摘要，供界面启动时打印 */
  describe(): string;
}

export function createRuntime(opts?: RuntimeOptions): Runtime {
  const agent = new Agent({ maxSteps: opts && opts.maxSteps });

  return {
    agent: agent,
    describe(): string {
      const lines: string[] = [];
      lines.push("模型：" + agent.llm.name);
      lines.push("工具：" + agent.listTools().join(" / "));
      lines.push(
        "会话：" + agent.session.id + "（已累积 " + agent.session.size() + " 条消息）"
      );
      return lines.join("\n");
    },
  };
}
