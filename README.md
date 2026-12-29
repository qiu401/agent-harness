# agent-harness

v9 通用联网 Agent：**web_search / web_fetch / image_search / read_image / calculator** + 原生工具调用、ReAct 回退、预算管理与完整性校验。
TypeScript 实现，编译成 CommonJS，Node.js 直接运行。

## 一、目录结构

```
agent-harness
├── package.json
├── tsconfig.json
├── .env.example
├── README.md
├── scripts/
│   ├── selftest.js                 # 本地真实模型自测（合成题 / 独立网页题）
│   └── ocr.ps1                     # Windows 可选离线 OCR
├── tests/
│   ├── regression.js               # 离线回归测试
│   ├── integration.js              # 故障注入：真实编译后的循环和 CLI
│   ├── http-integration.js         # 本地 HTTP 模型协议与图片附件测试
│   ├── directory-integration.js    # 本地 HTTP 分页与详情抓取测试
│   ├── selftest-evaluator.js       # 答案完整性/约束检查
│   ├── fixtures/selftest-cases.js  # 300 道合成题、15 类任务
│   └── fixtures/web-cases.js       # 12 道独立公开来源联网题（含参考答案，仅供判分）
├── src/
│   ├── cli.ts                      # 命令行入口与 bench 输出整理
│   └── core/
│       ├── llm/index.ts            # 模型客户端与系统提示词
│       ├── agent/                  # Agent 决策
│       ├── agent-loop/index.ts     # ReAct 循环、预算与排除对象拦截
│       ├── deadline.ts             # 全链路等待时限、定时器回收
│       ├── answer-contract.ts      # 确定性日期、数值计算与金额格式校验
│       ├── bench-answer.ts         # 题型识别、证据分级、答案/表格清理
│       ├── pdf/extract.ts          # PDF 文本抽取与回退
│       ├── vision/                 # OCR、VLM、图表辅助
│       └── tools/                  # 搜索、抓取与其他工具
│           ├── search/             # 多后端融合、query-planner 与排除词逻辑
│           ├── calculator.ts       # 无 eval 的受限算术表达式
│           ├── web-fetch-utils.ts  # all_pages 参数解析纯函数
│           └── all-pages-utils.ts  # 分页名录重试候选排序
└── dist/                           # 由 src 编译生成，提交包中同步更新
```

## 二、快速开始

```bash
# 0. 获取代码
git clone https://github.com/qiu401/agent-harness.git
cd agent-harness

# 1. 安装依赖
npm install

# 2. 配置环境变量
cp .env.example .env
# 编辑 .env，至少填写 LLM_API_KEY；建议同时配置 DEEPSEEK_API_KEY 并启用 deepseek 搜索后端

# 3. 编译并启动
npm run build
node dist/cli.js chat
```

## 三、环境变量（.env）

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `LLM_API_KEY` | 大模型 API Key，必填 | 无 |
| `LLM_BASE_URL` | OpenAI 兼容接口地址 | `https://api.deepseek.com` |
| `LLM_MODEL` | 模型名 | `deepseek-chat` |
| `SEARCH_BACKENDS` | 启用的搜索后端，逗号分隔 | `deepseek,bing,toutiao` |
| `DEEPSEEK_API_KEY` | DeepSeek Search 专用 Key；未单独填写时回退使用 `LLM_API_KEY` | 无 |
| `SEARCH_MIN_SCORE` | 相关性阈值 0-1，越高越严格，0 关闭过滤 | `0.2` |
| `BOCHA_API_KEY` | 博查 Key（国内直连） | 无 |
| `ZHIPUAI_API_KEY` | 智谱联网搜索 Key | 无 |
| `SERPER_API_KEY` | Serper（Google 结果）Key | 无 |
| `SEARCH_STRATEGY` | `merge`（并发聚合）/ `fallback`（主备切换） | `merge` |
| `TAVILY_API_KEY` | 仅当启用 tavily 后端时需要 | 无 |
| `MAX_STEPS` | ReAct 最大步数（上限 60） | `30` |
| `IMAGE_TERMINAL` | 设为 `off` 关闭终端内出图 | 开启 |
| `LLM_JSON_MODE` | 设为 `off` 关闭 `response_format` 强约束 | 开启 |

> 多跳事实检索建议保留 `deepseek`：配置 `DEEPSEEK_API_KEY`，或确认 `LLM_API_KEY` 是可用于 DeepSeek Search 的 Key。
> 若没有 DeepSeek Key，可将 `SEARCH_BACKENDS` 改为已配置的其他后端；搜索覆盖和多跳题表现可能下降。
> 换模型供应商只改上面三项，代码不用动。

## 四、命令

```bash
node dist/cli.js chat                        # 交互式对话
node dist/cli.js ask "问题"                  # 单轮问答，只输出答案文本（脚本/评测调用）
node dist/cli.js bench prompt "问题"          # 按评测协议输出 <hb_result> JSON 与轨迹
node dist/cli.js web-search "关键词" 3        # 直接测搜索
node dist/cli.js web-fetch "https://..."     # 直接测抓取
node dist/cli.js tools                       # 列出工具
node dist/cli.js help                        # 用法
```

评测模式（`bench`）与终端对话用两套互不干扰的系统提示词：`bench` 面向机器判分，答案首行即结论、默认纯文本不带 Markdown、不附链接清单；若题目明确要求 Markdown 表格或其他格式则遵守；`chat` 仍是面向人读的详尽回答。题面里若带图片附件，`bench` 会先用 Windows 自带 OCR 把图上的文字读进题干，再开始检索。

交互界面内支持：`/help`、`/tools`、`/history`、`/env`、`/clear`、`exit`。

`ask` 命令用于被脚本或评测程序调用：问题可以写在参数里，也可以从标准输入传入；标准输出只有答案正文，思考过程、工具调用与状态栏一律不打印；失败时退出码为 1，错误信息走标准错误。

```bash
node dist/cli.js ask "海南自由贸易港哪天封关"
echo "海南自由贸易港哪天封关" | node dist/cli.js ask
```

## 五、主要工具做了什么

**web_search**
- 自动识别"最新 / 热门 / 榜单 / 排行 / 新闻"等时效性问题，补充当前年份与"最新"；
- 时效性问题默认只取近 30 天（`days` 参数可改）；
- 多后端并发聚合，按规范化 URL 去重（去掉 utm_* 等追踪参数）；
- 单个后端失败不影响整体，逐个后端状态写进结果头部；
- 每条结果带 `[来源后端] 标题`、来源域名、发布时间、真实链接、摘要。

**web_fetch**
- 抓取网页并转成纯文本（去脚本/样式/标签）；PDF 走文本层解析，财报与公告能直接读到附注表；
- PDF 抽取双引擎：先 `pdf-parse`，抽不到正文、平均每页字符过少，或用 `keyword` 指定的标签/金额一个都没命中时，自动回退 `pdfjs-dist` 并显式加载 CMap——CMap 决定中文（CJK）字体能否映射出 Unicode，缺了它整段中文会消失、只剩数字（MiniMax 中期报告：4,510 → 15,288 字符，"上市開支 5,733" 才拿得到）；
- 长文档支持 `keyword` 参数：围绕关键词截取上下文，而不是从头砍掉——关键数字往往在几万字之后；
- 额外提取页面链接（最多 20 条）与图片地址（最多 10 条）；
- 先剥离 `<script>` / `<style>` / 注释再提取，避免把 JS 模板串误判成链接；
- 同一域名连续失败 2 次即熔断，避免把步数浪费在打不开的站点上。

**OCR（图片读字）**
- 评测题常把关键信息画在"索引卡/索引图"里，模型看不见图就只能猜；
- 用 Windows 自带 `Windows.Media.Ocr` 离线识别，小图先放大两倍，中文逐字间空格做归一化；
- 识别结果替换掉题面里的图片链接，等价于让纯文本模型"看到"了图。

**image_search**
- 按关键词取图片地址（Bing 图片结果页解析），下载后直接在终端渲染；
- 用 ANSI 24bit 真彩色 + 半块字符（`▀`）绘制，每行上下两像素，画幅按终端宽度自适应；
- 非 TTY（管道、重定向）或设置 `IMAGE_TERMINAL=off` 时自动退回"下载 + 系统看图器打开"。

## 六、搜索后端怎么换（相关性不满意时看这里）

内置相关性过滤解决的是"明显无关"的结果，但如果免费抓取的后端本身质量就不够（返回大量导航页、旧文章），最有效的办法是换 API 后端。

| 后端 | 注册地址 | 注册方式 | 特点 |
| --- | --- | --- | --- |
| `bocha` | https://docs.bocha.cn | 国内手机号 | **国内直连、专为 AI 设计，中文质量最好，自带正文摘要** |
| `zhipu` | https://docs.bigmodel.cn | 国内手机号 | 智谱官方联网搜索，和 GLM 共用 Key |
| `tavily` | https://tavily.com | 邮箱 | 自带摘要，支持 news 时效 |
| `serper` | https://serper.dev | Google 账号 | Google 结果（需要能注册 Google） |
| `bing` / `duckduckgo` | 免注册 | — | 免费兜底，相关性一般 |

换用方式只改 `.env`，代码不用动。默认仍是 deepseek,bing,toutiao，不依赖 Tavily；已有配置优先保留，不建议临时更换可用后端：

国内环境推荐（不用外网）：

```
SEARCH_BACKENDS=bocha,bing
BOCHA_API_KEY=你的Key
```

有 Google 账号也可以用：

```
SEARCH_BACKENDS=serper,bing
SERPER_API_KEY=你的Key
```

拿不到 Key 时也可以先调阈值：

```
SEARCH_MIN_SCORE=0.35    # 更严格，只留高相关结果
SEARCH_MIN_SCORE=0        # 关闭过滤，全部返回
```

## 七、终端直接出图

不需要 Sixel / iTerm2 这类兼容性很差的图片协议：程序把图片解码成像素，再用 ANSI 24bit 前景色 + 背景色配合半块字符 `▀`，在普通 SSH 终端里直接画出彩色图像。画幅按终端宽度自适应，非 TTY 环境自动关闭渲染。

交互模式下两条命令：

```
/pic 红果短剧 海报          # 搜索图片，下载前 2 张并直接渲染
/pic 猫咪 3                 # 指定数量（1-5）
/img https://xxx/a.jpg      # 直接下载这个地址并渲染
```

想看原图时仍会保存到项目下的 `images/` 目录，可以手动打开。命令行也可以直接用：

```
node dist/cli.js image-search "红果短剧 海报" 5
node dist/cli.js img "https://xxx/a.jpg"
```

关闭终端渲染、退回系统看图器：

```
IMAGE_TERMINAL=off
```

## 八、自测与质量验证（不调用 Runner）

当前自测题库包含 **300 道合成题、15 类任务**。所有事实均写在题目材料中，使用虚构实体，不包含老师原题、原题答案或专属 URL。题库覆盖实体提取、精确标题、排除条件、多跳关系、数值汇总、计算、日期定位、比较选择、完整清单、多字段输出、排序排名、歧义识别、条件核验、单位换算和多条件筛选。

先进入 `agent-harness` 执行 `npm ci`（有 lock 文件）。无需 API 的回归与本地模拟服务测试：

```bash
npm test
```

v9 实际完成 684 项离线回归（包含 300 个合成题判定器 oracle 检查）、27 个 CLI/循环故障注入、5 个本地 HTTP 模型协议/附件验证、6 个真实抓取器本地分页场景，共 722 项通过。模拟服务不是实际模型，不能把这些数字当作正确率。Windows OCR 新增脚本未在当前 Linux 环境执行验证。

如需真正让 Agent 调用模型解题，先在本机配置自己的 `.env`，再执行：

```bash
npm install
# 默认：从 300 题中分层抽取 20 题，15 类至少各覆盖 1 题
npm run selftest
# 脚本会先自动执行 npm run build，再调用最新 dist；默认单题超时 180 秒
# 明确运行 20 题模拟抽测
npm run selftest:sample
# 快速检查 5 题
npm run selftest:quick
# 12 道独立公开事实题：真实检索 + 模型 + 评分
npm run selftest:web
# 完整运行 300 题（可能消耗较多 API 额度和时间）
npm run selftest:all
# 可复现抽样：相同 seed 得到相同题目组合
node scripts/selftest.js --limit=20 --seed=12345
# 自定义单题超时（毫秒）
node scripts/selftest.js --timeout=180000
```

自测器启动后会先自动执行 `npm run build`，确保测试使用当前 `src` 编译出的 `dist`，构建失败则停止，不会误跑旧版本。随后逐题调用本地 `node dist/cli.js bench --prompt "..."`，检查答案是否为空、字段是否缺失、排除项是否混入、完整数值及单位、精确名称、表格各行字段对应、重复行、排序与分数对应、逐字段换行、歧义约束，以及单题超时/协议错误。默认单题超时为 180 秒，可通过 `--timeout=180000` 调整。每次运行会在 `selftest-results/` 生成 JSON 与 Markdown 报告，并按任务类型统计通过率和耗时。

材料题只允许题面和 calculator，避免外部同名结果干扰；正常 bench 和 `selftest:web` 不启用材料隔离。联网题的答案和参考网址保存在测试 fixture，仅用于判分，不载入运行时。联网题题型覆盖精确标题、官方数值、机构文献、跨来源计算、排除与历史时间等，不声称代表老师题库。若 `SEARCH_BACKENDS` 包含 deepseek，请保留自己的 `DEEPSEEK_API_KEY`。运行 `npm run selftest:web` 可发现实际模型、网络、检索与证据链失败。

v9 在当前环境缺少真实模型凭据，真实模型快速自测在配置预检阶段已停止；没有真实模型准确率数据，没有执行老师 Runner。

**重要边界：**这 300 道是含材料的合成能力检查，主要测指令遵循、材料内推理和答案完整性；它们不是真实外部检索题，不能证明 Agent 能检索到未知网页，也不能推算老师抽取 20 道题的准确率。15 类只是通用能力维度，不代表老师题库实际分类。完整 300 题运行可能产生较高 API 费用；建议先跑 5 题，再跑 20 题，最后按需跑全量。脚本只调用本地 CLI，绝不调用 `harness-bench run`、`--rerun` 或 `run-final2024.cmd`。

## 九、常见问题

1. **`TS2305: Module './web-fetch' has no exported member 'webFetchPlugin'`**
   工具实现和插件包装放反了。`webFetchTool` 在 `src/core/tools/web-fetch.ts`，`webFetchPlugin` 在 `src/plugins/web-fetch.ts`。

2. **`TS1005: '}' expected`**
   文件被截断（nano 粘贴长文件常见）。用 `wc -l src/app/chat.ts` 核对行数，建议用 VSCode 远程拖拽或 scp 覆盖。

3. **回答里出现裸 JSON / 提示"已达到最大步数"**
   已内置三层兜底：
   ① 括号平衡扫描，只取第一个完整 JSON 对象（多 JSON、代码块、尾逗号都能解析）；
   ② 模型直接输出自然语言时，识别为最终答案并直接采纳，不再判失败；
   ③ 连续格式错误或步数用尽时，自动进入"收尾"——只允许模型总结、禁止再调工具，避免撞上上限就报错。

4. **`routing_cooldown` / 401 / 429**
   是模型网关侧限流或余额问题，不是本项目的 bug：换 `LLM_BASE_URL` / Key 重试，或稍后再试。

5. **web_fetch 报"这是搜索引擎结果页"**
   这是有意拦截：抓 bing/google/baidu 的 `/search?q=` 只会浪费步数，应该用 `web_search`，或抓具体文章链接。

6. **搜索结果点进去还是无关**
   已被两层处理：① 融合层按检索词给每条结果打分，低于 `SEARCH_MIN_SCORE` 的丢弃；② `web_fetch` 丢弃站点导航（首页/分类/榜单/社区/下载）并按内容主键去重，同一部剧只留详情页。仍不满意就把 `SEARCH_BACKENDS` 换成 `serper`。

7. **搜索返回"所有搜索后端均未返回结果"**
   检查 DeepSeek Search 密钥、余额和网络；保留可用后端，移除欠费且不需要的可选后端，例如 Tavily。

8. **PDF 抓下来只有数字、没有中文（导致"查不到精确值"）**
   中文 PDF 的字体通常要靠 CMap 才能映射成 Unicode，`pdf-parse` 没给 pdf.js 传 CMap 目录，中文会整段丢失、只剩数字和英文。现在由 `src/core/pdf/extract.ts` 兜底：抽字不完整或 `keyword` 没命中时，自动改用 `pdfjs-dist` + `pdfjs-dist/cmaps` 重抽；`web_fetch` 报错信息里会带上两个引擎各抽到多少字符，便于判断。若两边都为空，说明是扫描图片型 PDF（没有文本层），需要换 HTML 来源或走 OCR。


## 十、V9 复杂题预算与完整性

- 终端 chat-bench 和评测 bench 使用相同预算守卫：循环总预算约 130 秒，最后 25 秒预留收尾；普通工具单次最多等待 18 秒，完整目录抓取最多等待 70 秒且不得超出剩余预算。简单/复杂题最多 12/16 次工具尝试，最多 6 次搜索、连续搜索最多 3 次。网络请求和操作系统退出可能另有开销。
- 同站失败限制独立；重复调用拦截，整表抓取不会因 offset 改变而重复执行。完整目录通过覆盖和行数校验后直接输出已验证表，部分失败不冒充完整。
- 独立新题不带上上一题的大量工具内容，明确追问保留精简的上一题问答。日期差和满足严格条件的材料求和通过确定性计算，保留非确定性问题的模型推理路径。
- 本次修复以可取得的 V7 代码为基线；未取得文档提到的 V8 源码。详见包根目录 V9-问题修复与自测报告.md。
