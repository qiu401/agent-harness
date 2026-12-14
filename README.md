# agent-harness

最小 core 的联网智能体骨架：**web_search + web_fetch + image_search 三个工具** + **ReAct 循环** + **终端交互界面**。
TypeScript 实现，编译成 CommonJS，Node.js 直接运行。

## 一、目录结构

```
agent-harness
├── package.json
├── tsconfig.json
├── .env.example          # 环境变量模板，复制为 .env 后填写
├── README.md
└── src
    ├── cli.ts                        # 命令行入口：chat / web-search / web-fetch / tools / help
    ├── app
    │   ├── runtime.ts                # 装配：加载 .env、注册插件、创建会话
    │   ├── chat.ts                   # 终端界面：颜色、卡框、富文本渲染、交互循环
    │   ├── image-render.ts           # 终端出图：ANSI 24bit 半块字符渲染
    │   └── image-open.ts             # 系统看图器兜底（非 TTY 或渲染关闭时）
    ├── core
    │   ├── env.ts                    # 极简 .env 解析
    │   ├── plugin-loader.ts          # 插件加载器（插件 = 一组工具）
    │   ├── session/index.ts          # 会话与轨迹落盘 traces/*.jsonl
    │   ├── llm/index.ts              # OpenAI 兼容客户端 + 系统提示词
    │   ├── agent/index.ts            # 决策 JSON 容错解析
    │   ├── agent-loop/index.ts       # ReAct 循环（步数上限可配，默认 30，含格式纠正与收尾）
    │   ├── pdf/extract.ts            # PDF 文本抽取：pdf-parse 优先，丢字/抽不全时回退 pdfjs-dist（补 CMap）
    │   └── tools
    │       ├── types.ts              # Tool / ToolResult 接口
    │       ├── index.ts              # 工具注册表
    │       ├── web-search.ts         # web_search 工具（时效增强 + 多后端融合）
    │       ├── web-fetch.ts          # web_fetch 工具（正文 + 链接 + 图片提取 + 域名熔断）
    │       ├── image-search.ts       # image_search 工具（搜图 → 下载 → 终端渲染）
    │       └── search
    │           ├── types.ts          # SearchBackend / SearchResultItem 等类型
    │           ├── index.ts          # 融合层：并发聚合、URL 去重、相关性打分、故障转移
    │           ├── tavily.ts         # Tavily 后端（需要 API Key）
    │           ├── bocha.ts          # 博查后端（国内直连，需要 API Key）
    │           ├── zhipu.ts          # 智谱联网搜索后端（需要 API Key）
    │           ├── serper.ts         # Serper 后端（Google 结果，需要 API Key）
    │           ├── bing.ts           # Bing 网页后端（免费）
    │           ├── duckduckgo.ts     # DuckDuckGo 后端（免费）
    │           └── html-util.ts      # HTML 去标签与实体解码
    └── plugins
        ├── index.ts                  # 预设插件清单
        ├── web-search.ts             # web-search 插件包装
        └── web-fetch.ts              # web-fetch 插件包装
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
# 编辑 .env，至少填写 LLM_API_KEY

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
| `SEARCH_BACKENDS` | 启用的搜索后端，逗号分隔 | `tavily,bing` |
| `SEARCH_MIN_SCORE` | 相关性阈值 0-1，越高越严格，0 关闭过滤 | `0.2` |
| `BOCHA_API_KEY` | 博查 Key（国内直连） | 无 |
| `ZHIPUAI_API_KEY` | 智谱联网搜索 Key | 无 |
| `SERPER_API_KEY` | Serper（Google 结果）Key | 无 |
| `SEARCH_STRATEGY` | `merge`（并发聚合）/ `fallback`（主备切换） | `merge` |
| `TAVILY_API_KEY` | 仅当启用 tavily 后端时需要 | 无 |
| `MAX_STEPS` | ReAct 最大步数（上限 60） | `30` |
| `IMAGE_TERMINAL` | 设为 `off` 关闭终端内出图 | 开启 |
| `LLM_JSON_MODE` | 设为 `off` 关闭 `response_format` 强约束 | 开启 |

> 没有 Tavily Key 时，把 `SEARCH_BACKENDS` 设为 `bing` 即可，完全免费。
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

评测模式（`bench`）与终端对话用两套互不干扰的系统提示词：`bench` 面向机器判分，答案首行即结论、纯文本不带 Markdown、不附链接清单；`chat` 仍是面向人读的详尽回答。题面里若带图片附件，`bench` 会先用 Windows 自带 OCR 把图上的文字读进题干，再开始检索。

交互界面内支持：`/help`、`/tools`、`/history`、`/env`、`/clear`、`exit`。

`ask` 命令用于被脚本或评测程序调用：问题可以写在参数里，也可以从标准输入传入；标准输出只有答案正文，思考过程、工具调用与状态栏一律不打印；失败时退出码为 1，错误信息走标准错误。

```bash
node dist/cli.js ask "海南自由贸易港哪天封关"
echo "海南自由贸易港哪天封关" | node dist/cli.js ask
```

## 五、三个工具做了什么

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

换用方式只改 `.env`，代码不用动：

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

## 八、常见问题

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
   免费后端可能被限流。把 `SEARCH_BACKENDS` 改成 `bing,duckduckgo`，或配置 `TAVILY_API_KEY`。

8. **PDF 抓下来只有数字、没有中文（导致"查不到精确值"）**
   中文 PDF 的字体通常要靠 CMap 才能映射成 Unicode，`pdf-parse` 没给 pdf.js 传 CMap 目录，中文会整段丢失、只剩数字和英文。现在由 `src/core/pdf/extract.ts` 兜底：抽字不完整或 `keyword` 没命中时，自动改用 `pdfjs-dist` + `pdfjs-dist/cmaps` 重抽；`web_fetch` 报错信息里会带上两个引擎各抽到多少字符，便于判断。若两边都为空，说明是扫描图片型 PDF（没有文本层），需要换 HTML 来源或走 OCR。
