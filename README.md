# agent-harness —— dsh 最小 core 实现

对照官方 `deepseek-harness` 的 `packages/core` 结构，用 TypeScript 实现的最小可运行版本：
**agent（门面）+ agent-loop（ReAct 循环）+ llm（决策）+ session（上下文）+ plugins（预置工具插件）+ app（交互外壳）+ CLI**。

## 目录结构

```
agent-harness/
├── package.json
├── tsconfig.json
├── .env.example                # 环境变量示例（真实 .env 不进 git）
└── src/
    ├── cli.ts                  # 命令行入口（解析命令、加载 .env、打印结果）
    ├── app/
    │   ├── runtime.ts          # 应用装配层：把 core 装成一个可运行的程序
    │   └── chat.ts             # TUI 交互：REPL 循环，同一会话连续多轮
    ├── plugins/                # preset 插件目录：每个插件声明自己的工具
    │   ├── web-search.ts       # web-search 插件（Tavily 检索）
    │   ├── web-fetch.ts        # web-fetch 插件（网页正文抓取）
    │   └── index.ts            # 预置插件清单 presets
    └── core/
        ├── agent/index.ts      # Agent 门面：组装 LLM + Session + AgentLoop
        ├── agent-loop/index.ts # 最小 ReAct 循环：思考 → 调工具 → 观察 → 再思考
        ├── llm/index.ts        # LLM 层：规则式 / OpenAI 兼容两种实现
        ├── session/index.ts    # 会话上下文：消息历史
        ├── plugin-loader.ts    # 插件管理器：加载 preset、汇总注册、按名分发
        ├── env.ts              # 极简 .env 加载器
        └── tools/
            ├── types.ts        # Tool / ToolResult 接口定义
            ├── web-search.ts   # web_search 工具（Tavily 后端）
            ├── web-fetch.ts    # web_fetch 工具（抓取网页转纯文本）
            └── index.ts        # 对外注册表（由 PluginLoader 装配）
```

## 安装与编译

```bash
cd ~/agent-harness
npm install
cp .env.example .env        # 填入 TAVILY_API_KEY
./node_modules/.bin/tsc --outDir dist
```

## 环境变量

| 变量 | 作用 |
|---|---|
| `TAVILY_API_KEY` | Tavily 联网检索密钥，在 https://app.tavily.com 后台生成 |
| `LLM_API_KEY` | 可选，接入真实大模型（OpenAI 兼容接口） |
| `LLM_BASE_URL` | 可选，模型接口地址，默认 DeepSeek |
| `LLM_MODEL` | 可选，模型名，默认 `deepseek-chat` |

## 命令

```bash
# 列出所有已注册工具
node dist/cli.js tools

# 搜索（默认 3 条，最多 10 条）
node dist/cli.js web-search "TypeScript node-fetch 用法" 3

# 抓取单个网页
node dist/cli.js web-fetch https://httpbin.ceshiren.com/get

# 串联演示：先搜索，再抓取第一条结果
node dist/cli.js run "deepseek harness"

# 完整最小 core：Agent 自主决定调用哪个工具，直到得出答案
node dist/cli.js agent "TypeScript node-fetch 用法"

# TUI 交互模式：进程不退出，同一会话连续多轮（exit 或 Ctrl+C 退出）
node dist/cli.js chat
```

## preset 插件管理

对照 dsh 的 preset 机制：每个插件是一个独立模块，只声明「我叫什么、我提供哪些工具」；
`PluginLoader` 启动时加载 `plugins/index.ts` 里的 `presets` 清单，把所有工具汇总注册成一张表，
agent-loop 按工具名从这张表里分发调用。

新增工具时，只需在 `plugins/` 下新建一个插件文件并登记到 `presets` 数组，
**agent / agent-loop 等核心代码不用改动**。

## TUI 交互模式（chat）

`agent` 命令一问一答就退出，`chat` 让进程常驻，把多轮提问串在同一条会话上。
界面按参考图风格打印工具调用与耗时：

```
> · 我还没有任何资料，先用 web_search 检索关键词「deepseek harness」
> web_search {query="deepseek harness", limit=3}
> web_search · 1650 ms
· 搜索结果里第一条链接最相关，用 web_fetch 抓取正文
> web_fetch {url="https://..."}
> web_fetch · 820 ms
· 已经拿到正文，信息足够，可以给出最终回答

（模型回答正文）
```

第二轮追问不再重新搜索，而是直接引用上一轮正文——这是 Session 记忆在起作用。
内置命令：`/tools` 列工具、`/history` 看会话消息、`/help` 帮助、`exit` 退出。

## 各模块职责

| 模块 | 职责 |
|---|---|
| `agent` | 对外门面，把 LLM、Session、AgentLoop 组装起来，暴露 `run(task)` |
| `agent-loop` | ReAct 循环：把会话历史交给 LLM → 解析决策 JSON → 执行工具 → 结果写回会话 → 下一轮 |
| `llm` | 只做一件事：输入对话历史，输出决策文本（`{action:"tool"...}` 或 `{action:"final"...}`） |
| `session` | 保存每一轮的 user / assistant / tool 消息，是循环能连续推进的记忆基础 |
| `plugin-loader` | 加载 preset 插件，汇总工具注册表，按名称分发调用 |
| `plugins` | 预置工具插件：web-search、web-fetch，新增工具在这里登记 |

## 两种 LLM 模式

- **规则式（默认）**：不需要 API Key。用“没有资料 → 先搜索；有搜索结果 → 抓第一条正文；
  有正文 → 总结”的规则模拟模型决策，用来演示 ReAct 循环的形状。
- **OpenAI 兼容（可选）**：设置环境变量后自动切换到真实模型。

```bash
export LLM_API_KEY=你的key
export LLM_BASE_URL=https://api.deepseek.com/v1   # 可选
export LLM_MODEL=deepseek-chat                    # 可选
node dist/cli.js agent "搜索 TypeScript 的用法并总结"
```

## 设计要点

1. **统一工具接口**：每个工具都有 `name / description / parameters / run`，
   `description` 和 `parameters` 就是喂给大模型做工具选择的元数据。
2. **插件化注册**：工具以 preset 插件形式登记，`PluginLoader` 汇总后对外提供
   `getTool(name)` 与 `describeTools()`，核心循环不感知工具具体实现。
3. **Tavily 检索**：web_search 走 Tavily `/search` 接口，返回标题、链接和正文摘要；
   密钥从环境变量读取，不写进代码。
4. **抓取后处理**：去掉 script/style/注释标签，HTML 转纯文本，超长内容截断到 4000 字符，
   避免把整页塞进模型上下文。
5. **决策容错**：模型输出前后带解释文字或 ```json 代码块也能解析；解析失败时直接当答案返回，
   不会让循环卡死。
6. **步数上限**：默认 6 步，防止模型反复调工具不收敛。
