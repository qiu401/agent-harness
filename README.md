# agent-harness —— dsh 最小形态 Agent（命令行聊天）

对照 dsh（deepseek-harness）最小 core 的分层架构，用 TypeScript 独立实现的可运行命令行 Agent：
**agent（门面）+ agent-loop（ReAct 循环）+ llm（决策）+ session（上下文）+ plugin-loader（插件管理）+ plugins（预置工具）+ app（命令行聊天外壳）+ CLI**。

支持 `web-search`（**Tavily + Bing + DuckDuckGo 多后端融合检索**，自动聚合去重与故障转移）
与 `web-fetch`（网页正文抓取）两个工具，
在 `chat` 交互模式下由大模型自主决定“思考 → 调用工具 → 观察 → 再思考 → 作答”，
并在终端实时打印工具调用、耗时、会话 trace 与底部状态栏。

---

## 一、中期检查要求对照

| 要求 | 实现位置 | 状态 |
|---|---|---|
| `web-search` 工具 | `src/core/tools/web-search.ts` + `src/core/tools/search/`（Tavily/Bing/DuckDuckGo 多后端融合） | ✅ |
| `web-fetch` 工具 | `src/core/tools/web-fetch.ts`（HTML 转纯文本） | ✅ |
| dsh 最小形态 agent | `src/core/agent` + `src/core/agent-loop` + `src/core/llm` + `src/core/session` | ✅ |
| 命令行聊天 | `node dist/cli.js chat`（多轮 REPL） | ✅ |
| 上传 GitHub | 本仓库 `main` 分支 | ✅ |

---

## 二、快速开始

### 1. 环境要求

- Node.js 12 及以上（开发与验证使用 Ubuntu 22.04 自带的 Node v12.22.9，本地 Node 22 亦可编译）；
- npm；
- 可选：Tavily API Key（联网搜索）、DeepSeek 或其他 OpenAI 兼容接口 Key（真实大模型）。
  不配置 `LLM_API_KEY` 时自动退回内置规则式 LLM，仍可演示完整 ReAct 流程。

### 2. 安装依赖

```bash
cd agent-harness
npm install
```

### 3. 配置环境变量

```bash
cp .env.example .env
```

编辑 `.env`，填入密钥（`.env` 已被 `.gitignore` 忽略，不会提交到 GitHub）：

```bash
TAVILY_API_KEY=tvly-xxxx          # 可选：高质量搜索后端；不填也可用免费 Bing 后端
SEARCH_BACKENDS=tavily,bing       # 可选：启用后端，默认 tavily,bing
SEARCH_STRATEGY=merge             # 可选：merge 聚合去重（默认）/ fallback 主备切换
LLM_API_KEY=sk-xxxx
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_MODEL=deepseek-v4-flash
```

### 4. 编译 TypeScript

```bash
# 常规机器
./node_modules/.bin/tsc --outDir dist

# 内存较小的云服务器（如 2G/4G）建议限制编译堆大小
node --max-old-space-size=512 ./node_modules/.bin/tsc --outDir dist
```

编译成功后生成 `dist/` 目录（`cli.js`、`app/`、`core/`、`plugins/`）。

### 5. 启动命令行聊天

```bash
node dist/cli.js chat
```

出现 `>` 提示符后输入问题回车即可；输入 `exit` 或按 `Ctrl+C` 退出。

---

## 三、现场演示脚本（建议按此顺序）

1. `node dist/cli.js tools`：列出插件装配后注册的工具；
2. `node dist/cli.js search-backends`：查看 Tavily/Bing/DuckDuckGo 各后端可用状态；
3. `node dist/cli.js web-search "湛江今天天气" 5`：直接调用融合搜索，观察头部“后端状态”与每条结果的 `[来源]` 标记；
4. `node dist/cli.js chat`：进入交互模式；
5. 输入一个需要联网的问题，例如 `湛江今天天气如何`，观察：
   - 灰点思考行；
   - 黄点工具调用行 `● web-search {"query":"...","limit":5}`；
   - 绿点完成行 `● web-search · 1469 ms`；
   - 模型基于搜索结果给出的分段回答；
6. 继续追问（如 `那明天呢`），展示 Session 多轮上下文保留；
7. 退出后查看会话 trace 文件：
   ```bash
   ls ~/.dsh/sessions/
   cat ~/.dsh/sessions/<会话ID>/session.jsonl
   ```

---

## 四、命令一览

```bash
node dist/cli.js tools                         # 列出所有已注册工具
node dist/cli.js search-backends               # 列出多搜索后端及可用状态
node dist/cli.js web-search "关键词" [条数]     # 多后端融合搜索（默认 3 条，上限 10）
node dist/cli.js web-fetch <URL>               # 直接调用 web_fetch 抓取网页正文
node dist/cli.js run "关键词"                   # 串联演示：先搜索，再抓取第一条结果
node dist/cli.js agent "任务描述"               # 完整 Agent：自主决定调用哪个工具直到作答
node dist/cli.js chat                          # 命令行聊天（多轮交互，exit 退出）
```

`chat` 内置命令：`/tools` 列工具、`/history` 查看本会话消息、`/help` 帮助、`exit` 退出。

---

## 五、目录结构

```
agent-harness/
├── package.json
├── tsconfig.json
├── .env.example                # 环境变量示例（真实 .env 不进 git）
└── src/
    ├── cli.ts                  # 命令行入口：解析命令、加载 .env、打印结果
    ├── app/
    │   ├── runtime.ts         # 应用装配层：把 core 装成可运行的程序
    │   └── chat.ts            # TUI 交互：REPL 循环、圆点日志、状态栏、trace
    ├── plugins/                # preset 插件目录：每个插件声明自己的工具
    │   ├── web-search.ts      # web-search 插件（Tavily 检索）
    │   ├── web-fetch.ts       # web-fetch 插件（网页正文抓取）
    │   └── index.ts           # 预置插件清单 presets
    └── core/
        ├── agent/index.ts     # Agent 门面：组装 LLM + Session + AgentLoop
        ├── agent-loop/index.ts# 最小 ReAct 循环：思考 → 调工具 → 观察 → 再思考
        ├── llm/index.ts       # LLM 层：规则式 / OpenAI 兼容两种实现
        ├── session/index.ts   # 会话上下文：消息历史 + trace jsonl 落盘
        ├── plugin-loader.ts   # 插件管理器：加载 preset、汇总注册、按名分发
        ├── env.ts             # 极简 .env 加载器（不依赖 dotenv）
        └── tools/
            ├── types.ts        # Tool / ToolResult 接口定义
            ├── web-search.ts   # web_search 工具（融合层入口，契约不变）
            ├── web-fetch.ts   # web_fetch 工具（抓取网页转纯文本）
            ├── index.ts       # 对外注册表（由 PluginLoader 装配）
            └── search/        # 多搜索后端融合
                ├── types.ts       # SearchBackend / 融合结果接口
                ├── tavily.ts      # Tavily 后端（需 API Key）
                ├── bing.ts        # Bing 免费 HTML 后端
                ├── duckduckgo.ts  # DuckDuckGo 免费 HTML 后端
                ├── html-util.ts   # HTML 去标签 / 实体解码
                └── index.ts       # 融合编排：merge 聚合去重 / fallback 主备切换
```

---

## 六、架构与工作流程

### 1. ReAct 循环（agent-loop）

每一轮执行：

1. 把 Session 中的历史消息整理后交给 LLM；
2. LLM 返回一段决策 JSON：`{"thought":"...","action":"tool","tool":"web_search","args":{...}}`
   或 `{"thought":"...","action":"final","answer":"..."}`；
3. 若调用工具，`PluginLoader` 按工具名取出工具并执行，结果写回 Session；
4. 若给出最终答案，结束循环并返回；
5. 默认最多 6 步，防止模型反复调用工具不收敛。

### 2. 插件化装配（preset + PluginLoader）

对照 dsh 的 preset 机制：每个插件是一个独立模块，只声明「我叫什么、我提供哪些工具」；
`PluginLoader` 启动时加载 `plugins/index.ts` 中的 `presets` 清单，把所有工具汇总成注册表，
agent-loop 按工具名分发调用。

新增工具时，只需在 `plugins/` 下新建插件文件并登记到 `presets` 数组，
**agent / agent-loop 等核心代码不用改动**。

### 3. 会话记忆与 trace

- `Session` 保存每一轮的 `user / assistant / tool` 消息，下一轮整体交给模型，实现多轮上下文；
- 每条消息同时追加写入 `~/.dsh/sessions/<session-id>/session.jsonl`，便于事后复盘与审查。

### 4. 两种 LLM 模式

- **规则式（默认）**：无需 API Key，用“没有资料 → 先搜索；有搜索结果 → 抓第一条正文；有正文 → 总结”的规则模拟决策，用于演示 ReAct 流程；
- **OpenAI 兼容（可选）**：配置 `LLM_API_KEY` 后自动切换到真实模型（DeepSeek 等）。
  工具观察消息在发往模型时降级为 `user` 角色并加 `[工具观察]` 前缀，兼容文本协议（无原生 function calling）。

### 5. 多搜索后端融合（web-search）

`web_search` 不绑定单一搜索源，而是经 `src/core/tools/search/` 融合层调度多个后端：

- **后端适配**：`tavily.ts`（Tavily `/search`，需 Key）、`bing.ts`（cn.bing.com 结果页解析，免费）、`duckduckgo.ts`（html.duckduckgo.com，免费）均实现统一的 `SearchBackend` 接口（`name / label / available / search`）；
- **启用配置**：`.env` 中 `SEARCH_BACKENDS` 逗号分隔选择后端，默认 `tavily,bing`；`SEARCH_STRATEGY=merge`（默认）并发请求、合并结果并按规范化 URL 去重；`fallback` 按优先级串行、首个非空即返回（主备故障转移）；
- **容错与可观测**：单个后端超时或解析失败会被收敛为 outcome，不影响其他后端；工具返回头部打印 `检索策略` 与各后端 `成功条数 / 失败原因`，每条结果带 `[来源]` 标记，便于审查融合过程；
- **扩展方式**：新增搜索源只需实现 `SearchBackend` 并加入 `search/index.ts` 的 `ALL_BACKENDS`，`web_search` 工具与上层 agent 无需改动。

---

## 七、TUI 界面说明

`chat` 模式按参考图风格渲染：

```
DDDD  SSSS  H  H
D  D  S  S  H  H
D  D  SSS   HHHHH
D  D  S  S  H  H
DDDD  SSSS  H  H
agent-harness
/help 帮助 · Esc 取消 · Ctrl+C 取消或退出
trace: /root/.dsh/sessions/sess-xxxx/session.jsonl
> 湛江今天天气如何
● 用户询问湛江今天的天气，需要调用搜索工具查询最新信息。
● web-search {"query":"湛江今天天气 实时天气预报","limit":5}
● web-search · 1469 ms
● 已获取湛江天气信息……
（模型给出的分段回答）
本轮完成
────────────────────────────────────────
deepseek/deepseek-v4-flash · 就绪 · 待处理 0
```

- 灰点：模型思考 / 工具观察；黄点：工具调用参数；绿点：工具成功并显示耗时；红点：工具失败；
- 底部状态栏显示当前模型、就绪状态与待处理步数；
- 非 TTY 环境（如管道）自动退化为纯文本输出。

---

## 八、设计要点

1. **统一工具接口**：每个工具实现 `name / description / parameters / run`，元数据供模型做工具选择；
2. **插件化注册**：`PluginLoader` 汇总工具并提供 `getTool(name)`、`describeTools()`，核心循环不感知具体实现；
3. **多后端融合检索**：`web_search` 经 `search/` 融合层并发调用 Tavily/Bing/DuckDuckGo，merge 策略按 URL 去重聚合、fallback 策略主备故障转移；单后端失败自动跳过，密钥仅从环境变量读取；
4. **网页抓取后处理**：去除 script/style/注释标签，HTML 转纯文本，超长内容截断到 4000 字符；
5. **决策容错**：模型输出前后带解释文字或 ```json 代码块也能解析；解析失败时直接把输出作为答案，避免循环卡死；
6. **低内存友好**：编译支持限制 Node 堆大小，可在 2G/4G 云服务器上构建。

---

## 九、常见问题

- **编译报内存不足**：使用 `node --max-old-space-size=512 ./node_modules/.bin/tsc --outDir dist`；
- **模型返回 400 / 模型不存在**：确认 `LLM_MODEL` 为 `deepseek-v4-flash` 或 `deepseek-v4-pro`，`LLM_BASE_URL` 以 `/v1` 结尾；
- **web-search 失败**：先运行 `node dist/cli.js search-backends` 查看后端状态；Tavily 检查 `TAVILY_API_KEY` 与 `api.tavily.com` 连通性；免费 Bing 后端无需 Key，可在 `.env` 设置 `SEARCH_BACKENDS=bing` 单独使用；
- **`.env` 不生效**：确认在项目根目录运行、修改后重启 `chat`；`.env` 不会进入 Git；
- **提示符混淆**：`chat` 内的输入提示符是 `>`，不是 shell 的 `root@...#`，命令要在对应提示符下输入。

---

## 十、参考与原创声明

本项目为课程中期检查作业，**参考 dsh（deepseek-harness）最小 core 的分层架构与 ReAct 循环思想**
（agent / agent-loop / llm / session / tools / plugins 的职责划分），具体代码为作者独立编写的最小教学实现，
**未复制官方源码，也未使用同学代码**。其中多搜索后端融合层（Tavily/Bing/DuckDuckGo 适配、
并发聚合去重与主备故障转移）、Tavily 检索接入、preset 插件加载器、TUI 渲染、
极简 `.env` 加载器、会话 trace 落盘等均为自行实现。

Tavily 与 DeepSeek 为第三方云服务，API 密钥仅保存在本地 `.env`（已被 `.gitignore` 忽略），不进入版本库。
