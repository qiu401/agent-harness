import { Session, ChatMessage } from "../session";
import { chatCompletion, chatCompletionTool, buildSystemPrompt } from "../llm";
import { parseDecision, stringifyDecision, extractFirstJsonObject } from "../agent";
import { getTool, openAiToolSchemas } from "../tools";
import { Tool } from "../tools/types";

/** 单步轨迹（供界面渲染与调试） */
export interface LoopStep {
  index: number;
  thought: string;
  /** tool:xxx / final / parse_error / llm_error */
  action: string;
  /** 工具名或答案摘要 */
  detail: string;
  /** 工具返回的完整观察（可能很长） */
  observation: string;
  /** 工具入参（轨迹留档用） */
  args?: Record<string, any>;
  ok: boolean;
  durationMs?: number;
}

export interface LoopResult {
  ok: boolean;
  answer: string;
  steps: LoopStep[];
  reason?: string;
}

export interface LoopOptions {
  /** 最大工具调用步数，默认 10（格式纠正不计入） */
  maxSteps?: number;
  /** 每完成一步回调一次，用于界面即时显示 */
  onStep?: (step: LoopStep) => void;
  /** 提示词风格：chat（终端聊天，默认）/ bench（评测，答案面向机器判分） */
  profile?: "chat" | "bench";
}

/** 截断工具观察后再塞进上下文，防止长网页把 token 撑爆 */
export function capObservation(text: string, maxLength?: number): string {
  const limit = maxLength || 6000;
  if (text.length <= limit) return text;
  return text.slice(0, limit) + "\n...(工具观察已截断，原文共 " + text.length + " 字符)";
}

/**
 * 把会话历史整理成发给大模型的 messages
 * tool 角色的消息在多数 OpenAI 兼容服务里需要 tool_call_id，
 * 这里统一转成 user 文本，兼容性最好。
 */
function buildMessages(session: Session, systemPrompt: string): ChatMessage[] {
  const history = session.getMessages();
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];

  for (const m of history) {
    if (m.role === "system") continue;
    const message: any = { role: m.role, content: m.content };
    if (m.toolCallId) message.tool_call_id = m.toolCallId;
    if (m.toolCalls) message.tool_calls = m.toolCalls;
    // 思考模式（deepseek-reasoner 等）要求把 assistant 的 reasoning_content 原样回传，
    // 否则下一轮工具调用会直接返回 HTTP 400。
    if (m.role === "assistant" && m.reasoningContent) message.reasoning_content = m.reasoningContent;
    messages.push(message);
  }
  return messages;
}

/** 清理模型直接给出的自然语言答案：去掉代码块包裹与常见前缀 */
function cleanNaturalAnswer(text: string): string {
  let out = String(text || "").trim();
  out = out.replace(/^```[a-zA-Z]*\n?/, "").replace(/```\s*$/, "").trim();
  out = out.replace(/^(最终回答|最终答案|Answer|回答)[:：]\s*/i, "").trim();
  return out;
}

/** 判断一段文本是否像可以直接采纳的最终答案（而不是半截思考） */
function isUsableNaturalAnswer(text: string): boolean {
  const value = text.trim();
  if (value.length < 30) return false;
  if (value.indexOf('"action"') !== -1) return false;
  if (value.indexOf('"thought"') !== -1) return false;
  return true;
}

/** 工具调用失败时的可读错误文本 */
function errorText(err: any): string {
  return "工具执行失败：" + String((err && err.message) || err);
}

/** 延迟引用，避免 tools 与 agent-loop 之间的循环依赖在加载期出问题 */
function describeToolsForPrompt(): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const tools = require("../tools") as typeof import("../tools");
  return tools.describeTools();
}

/**
 * 收到步数上限后的收尾：只允许模型输出最终答案，不允许再调工具。
 * 这是"跑到第 10 步还没结论"的兜底，避免直接报"执行中断"。
 */
async function finalizeAnswer(
  session: Session,
  steps: LoopStep[],
  onStep?: (step: LoopStep) => void,
  profile?: string
): Promise<LoopResult> {
  const startedAt = Date.now();

  session.addMessage(
    "user",
    "[收尾指令] 已达到工具调用步数上限。请立即基于上面所有工具返回结果给出最终答案，" +
      "只输出一个 JSON 对象：{\"thought\":\"...\",\"action\":\"final\",\"answer\":\"...\"}；" +
      "不要再调用任何工具，不要输出其他内容。对于无法确认的信息，在答案里明确说明无法确认。"
  );

  try {
    const raw = await chatCompletion(
      buildMessages(session, buildSystemPrompt(describeToolsForPrompt(), profile))
    );
    const parsed = parseDecision(raw);

    let answer = "";
    if (parsed.decision && parsed.decision.action === "final" && parsed.decision.answer) {
      answer = parsed.decision.answer;
    } else {
      answer = cleanNaturalAnswer(raw);
    }

    if (answer && answer.length >= 10) {
      const step: LoopStep = {
        index: steps.length,
        thought: "步数已满，进入收尾总结",
        action: "final",
        detail: answer.slice(0, 120),
        observation: answer,
        ok: true,
        durationMs: Date.now() - startedAt,
      };
      steps.push(step);
      session.addMessage("assistant", answer);
      if (onStep) onStep(step);
      return { ok: true, answer: answer, steps: steps };
    }
  } catch {
    // 收尾调用失败，落回下面的失败返回
  }

  return {
    ok: false,
    answer: "",
    steps: steps,
    reason: "已达到最大步数且收尾失败，请把问题问得更具体（例如直接指定榜单或年份）。",
  };
}

/**
 * ReAct 循环主体
 * 1. 把历史 + 系统提示词发给模型
 * 2. 解析决策：tool -> 执行工具并写回会话；final -> 结束
 * 3. 解析失败时：若模型给的是自然语言答案则直接采纳；否则要求纠正（不占用步数）
 * 4. 步数用尽后进入收尾，强制模型总结，而不是直接报错
 */
export async function runAgentLoop(
  session: Session,
  userInput: string,
  options?: LoopOptions
): Promise<LoopResult> {
  const maxSteps = options && options.maxSteps ? options.maxSteps : 30;
  const onStep = options ? options.onStep : undefined;
  const profile = options ? options.profile : undefined;

  session.addMessage("user", userInput);

  const steps: LoopStep[] = [];
  let usedSteps = 0;
  let formatRetries = 0;
  let guard = 0;

  while (usedSteps < maxSteps) {
    guard++;
    if (guard > maxSteps + 6) break;

    const stepStartedAt = Date.now();
    const nativeSystemPrompt = buildSystemPrompt(describeToolsForPrompt(), options ? options.profile : undefined);

    let native;
    try {
      native = await chatCompletionTool(buildMessages(session, nativeSystemPrompt), openAiToolSchemas());
    } catch (err: any) {
      const step: LoopStep = {
        index: steps.length,
        thought: "",
        action: "llm_error",
        detail: "",
        observation: errorText(err),
        ok: false,
        durationMs: Date.now() - stepStartedAt,
      };
      steps.push(step);
      if (onStep) onStep(step);
      return { ok: false, answer: "", steps: steps, reason: errorText(err) };
    }

    if (native.toolCalls && native.toolCalls.length > 0) {
      // 一条 assistant 消息携带本轮所有工具调用（以及思考模式的 reasoning_content，必须原样回传）
      session.addMessage("assistant", "", {
        toolCalls: native.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
        reasoningContent: native.reasoningContent,
      });

      for (const call of native.toolCalls) {
        const tool: Tool | undefined = getTool(call.name);
        let observation: string;

        try {
          if (!tool) {
            observation = "工具不存在：" + call.name + "。当前可用工具如下：\n" + describeToolsForPrompt();
          } else {
            const result = await tool.run(call.arguments);
            observation = result.ok ? result.content : result.error || result.content;
          }
        } catch (err: any) {
          observation = errorText(err);
        }

        const step: LoopStep = {
          index: steps.length,
          thought: "",
          action: "tool:" + call.name,
          detail: call.name,
          observation,
          args: call.arguments,
          ok: true,
          durationMs: Date.now() - stepStartedAt,
        };
        steps.push(step);
        if (onStep) onStep(step);

        session.addMessage("tool", observation, { toolCallId: call.id, toolName: call.name });
      }

      usedSteps += native.toolCalls.length;
      continue;
    }

    if (native.content && native.content.trim()) {
      const answer = native.content.trim();
      const step: LoopStep = {
        index: steps.length,
        thought: "",
        action: "final",
        detail: answer.slice(0, 120),
        observation: answer,
        ok: true,
        durationMs: Date.now() - stepStartedAt,
      };
      steps.push(step);
      session.addMessage("assistant", answer);
      if (onStep) onStep(step);
      return { ok: true, answer: answer, steps: steps };
    }

    const startedAt = Date.now();
    let raw: string;

    try {
      const systemPrompt = buildSystemPrompt(describeToolsForPrompt(), options ? options.profile : undefined);
      raw = await chatCompletion(buildMessages(session, systemPrompt));
    } catch (err: any) {
      const step: LoopStep = {
        index: steps.length,
        thought: "",
        action: "llm_error",
        detail: "",
        observation: errorText(err),
        ok: false,
        durationMs: Date.now() - startedAt,
      };
      steps.push(step);
      if (onStep) onStep(step);
      return { ok: false, answer: "", steps: steps, reason: errorText(err) };
    }

    const parsed = parseDecision(raw);

    // ---- 解析失败：先判断是不是模型直接说了人话（不占用步数）----
    if (!parsed.decision) {
      const hasJson = extractFirstJsonObject(raw) !== null;
      const natural = cleanNaturalAnswer(raw);

      if (!hasJson && isUsableNaturalAnswer(natural)) {
        const step: LoopStep = {
          index: steps.length,
          thought: "模型直接给出最终回答",
          action: "final",
          detail: natural.slice(0, 120),
          observation: natural,
          ok: true,
          durationMs: Date.now() - startedAt,
        };
        steps.push(step);
        session.addMessage("assistant", natural);
        if (onStep) onStep(step);
        return { ok: true, answer: natural, steps: steps };
      }

      formatRetries++;
      const step: LoopStep = {
        index: steps.length,
        thought: "",
        action: "parse_error",
        detail: parsed.reason || "决策 JSON 解析失败",
        observation: raw.slice(0, 400),
        ok: false,
        durationMs: Date.now() - startedAt,
      };
      steps.push(step);
      if (onStep) onStep(step);

      // 连续多次纠正无效 -> 直接进入收尾，不要空转到步数上限
      if (formatRetries > 2) {
        return finalizeAnswer(session, steps, onStep, profile);
      }

      session.addMessage("assistant", raw.slice(0, 800));
      session.addMessage(
        "user",
        "[格式纠正] 你上一轮没有输出合法的单个决策 JSON。请严格只输出一个 JSON 对象，" +
          '格式为 {"thought":"...","action":"tool","tool":"web_search","args":{"query":"..."}} ' +
          '或 {"thought":"...","action":"final","answer":"..."}。不要输出多个 JSON，不要输出代码块，不要输出解释文字。'
      );
      continue;
    }

    const decision = parsed.decision;

    // ---- 最终答案 ----
    if (decision.action === "final") {
      const answer = decision.answer || "";
      const step: LoopStep = {
        index: steps.length,
        thought: decision.thought || "",
        action: "final",
        detail: answer.slice(0, 120),
        observation: answer,
        ok: true,
        durationMs: Date.now() - startedAt,
      };
      steps.push(step);
      session.addMessage("assistant", stringifyDecision(decision));
      if (onStep) onStep(step);
      return { ok: true, answer: answer, steps: steps };
    }

    // ---- 工具调用（这一步才真正消耗步数）----
    usedSteps++;
    const toolName = decision.tool || "";
    const tool: Tool | undefined = getTool(toolName);

    if (!tool) {
      const observation = "工具不存在：" + toolName + "。当前可用工具如下：\n" + describeToolsForPrompt();
      const step: LoopStep = {
        index: steps.length,
        thought: decision.thought || "",
        action: "tool:" + toolName,
        detail: JSON.stringify(decision.args || {}).slice(0, 120),
        observation: observation,
        ok: false,
        durationMs: Date.now() - startedAt,
      };
      steps.push(step);
      session.addMessage("assistant", stringifyDecision(decision));
      session.addMessage("tool", observation);
      if (onStep) onStep(step);
      continue;
    }

    const args = decision.args || {};
    session.addMessage("assistant", stringifyDecision(decision));

    let result: { ok: boolean; content: string; error?: string };
    try {
      result = await tool.run(args);
    } catch (err: any) {
      result = { ok: false, content: "", error: errorText(err) };
    }

    const detail =
      typeof args.query === "string"
        ? args.query
        : typeof args.url === "string"
        ? args.url
        : JSON.stringify(args).slice(0, 120);
    const observationText = result.ok ? result.content : "工具返回错误：" + (result.error || "未知错误");

    const step: LoopStep = {
      index: steps.length,
      thought: decision.thought || "",
      action: "tool:" + toolName,
      detail: detail,
      args: decision.args || {},
      observation: observationText,
      ok: result.ok,
      durationMs: Date.now() - startedAt,
    };
    steps.push(step);
    if (onStep) onStep(step);

    // bench 模式保留更长的工具观察：财报调整表往往超过默认 6000 字符，截断会丢掉后几行
    const observationLimit = profile === "bench" ? 12000 : 6000;
    session.addMessage("tool", capObservation(toolName + " 的返回结果：\n" + observationText, observationLimit));

    // 步数快用完时强制收尾，避免把剩余步数全耗在无效重试上
    const remaining = maxSteps - usedSteps;
    if (remaining <= 3 && remaining > 0) {
      session.addMessage(
        "user",
        "[步数预警] 只剩 " + remaining + " 步。从现在起不要再尝试新的网址、镜像、代理或新的关键词，" +
          "必须立刻用已经拿到的信息给出最终答案（action=final）。" +
          "信息不完整就如实写明哪一部分无法确认，绝对不要为了补细节继续调工具。"
      );
    }
  }

  // ---- 正常步数用尽：收尾总结 ----
  return finalizeAnswer(session, steps, onStep, profile);
}
