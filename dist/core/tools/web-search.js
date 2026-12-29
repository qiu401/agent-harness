"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.webSearchTool = void 0;
const deadline_1 = require("../deadline");
const query_planner_1 = require("./search/query-planner");
const query_plan_utils_1 = require("./search/query-plan-utils");
const search_1 = require("./search");
const image_search_1 = require("./image-search");
/**
 * 长查询在免费搜索后端容易被拆词错配（中文人名 + 多个限定词反而命中单字百科）。
 * 自动提炼几条“核心实体”短查询作为兜底，不依赖任何具体题目。
 */
function buildSimplifiedQueries(query) {
    // site: 查询本身已是强限定，拆词只会得到 site:xxx 这类导航首页，反而污染结果
    if (/^\s*site:/i.test(query))
        return [];
    const parts = query
        .replace(/["“”'']/g, " ")
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const candidates = [];
    if (parts.length >= 2) {
        const longest = [...parts].sort((a, b) => b.length - a.length)[0];
        candidates.push(parts[0], longest);
        if (parts.length > 2)
            candidates.push(parts.slice(0, 2).join(" "));
    }
    else if (parts.length === 1 && parts[0].length > 8) {
        candidates.push(parts[0].slice(0, 4));
    }
    return Array.from(new Set(candidates.filter((c) => c.length >= 2 && c !== query)));
}
/** 页面/栏目名不是实体：防止把「视频」「回答」当成检索对象污染查询。 */
const GENERIC_SECTION_WORDS = new Set([
    "视频", "影片", "回答", "主页", "页面", "列表", "榜单", "问题", "频道", "帖子", "文章",
]);
/** 从用户名/昵称类问题中提取被引号或 @ 标出的专有实体，避免被搜索引擎拆成单字百科。 */
function extractEntities(query) {
    const out = [];
    const quotedRe = /[「“"']([^「」“”"']{2,40})[”」"']/g;
    let qm;
    while ((qm = quotedRe.exec(query)) !== null) {
        const value = qm[1].trim();
        if (!GENERIC_SECTION_WORDS.has(value))
            out.push(value);
    }
    const handle = /@([A-Za-z0-9._-]{2,})/.exec(query);
    if (handle)
        out.push("@" + handle[1]);
    return Array.from(new Set(out.filter(Boolean)));
}
/** 是否为社交账号粉丝/互动榜单类题目（不是视频播放量最高题）。 */
function hasSocialLeaderboardIntent(query) {
    const leaderboard = /(粉丝互动榜|互动榜|粉丝榜|点赞榜|人气榜|排行榜|排名第一|榜首|第一名|top\s*1|leaderboard|ranking)/i.test(query);
    const social = /(博主|粉丝|微博|weibo|抖音|douyin|小红书|xiaohongshu|帖子|post|social)/i.test(query);
    return leaderboard && social;
}
/** 提取题干里的年月/月份表述，用于榜单检索词和时效窗口。 */
function extractPeriodLabel(query) {
    const yearMonth = /20\d{2}\s*年\s*\d{1,2}\s*月(?:份)?/.exec(query);
    if (yearMonth)
        return yearMonth[0].replace(/\s+/g, "");
    const month = /\d{1,2}\s*月(?:份)?/.exec(query);
    return month ? month[0].replace(/\s+/g, "") : "";
}
/** 按题干指定月份估算检索时效窗口；指定过去月份时不能只看最近 30 天。 */
function freshnessDaysForQuery(query) {
    const ym = /(20\d{2})\s*年\s*(\d{1,2})\s*月/.exec(query);
    if (!ym)
        return undefined;
    const target = new Date(Number(ym[1]), Number(ym[2]) - 1, 1);
    const now = new Date();
    const days = Math.ceil((now.getTime() - target.getTime()) / 86400000) + 31;
    if (!Number.isFinite(days) || days <= 0)
        return undefined;
    return Math.min(365, Math.max(1, days));
}
/** 去掉通用栏目词后，保留题干里真正有辨识度的实体片段 */
function extractDistinctQueryTokens(query) {
    return query
        .replace(/[「」“”"'@]/g, " ")
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/(YouTube|油管|知乎|微博|抖音|vidiq|stats|video|videos|页面|页|page|列表|list|清单|栏目|榜单|主页|频道|channel|播放量|播放|观看|觀看|views?|viewed|most|top|highest|latest|recent|uploads|次數|次数|最高|最多|涉及|什么|什麼|领域|領域|的|中|在|是|吗|嗎|？|\?)/gi, " ")
        .split(/\s+/)
        .filter((token) => /^[A-Za-z0-9._-]{2,40}$|^[\u4e00-\u9fff]{2,20}$/.test(token));
}
/** 列表汇总证据必须同时命中题干实体，避免把无关报告里的“播放量最高”当成答案依据 */
function isRelevantListSummary(item, originalQuery) {
    if (!LIST_SUMMARY_RE.test(item.content))
        return false;
    const haystack = (item.title + "\n" + item.content + "\n" + item.url).toLowerCase();
    const entities = extractEntities(originalQuery);
    if (entities.length > 0) {
        return entities.some((entity) => haystack.includes(entity.replace(/^@/, "").toLowerCase()));
    }
    return extractDistinctQueryTokens(originalQuery).some((token) => haystack.includes(token.toLowerCase()));
}
/** 社交榜单正文是否已命中题干实体；未命中时再补图片榜单截图候选。 */
function hasSocialTextEvidence(items, query) {
    const entities = extractEntities(query);
    if (entities.length === 0)
        return items.length > 0;
    return items.some((item) => {
        const body = (item.title + "\n" + item.content + "\n" + item.url).toLowerCase();
        return entities.some((entity) => {
            const value = entity.replace(/^@/, "").toLowerCase();
            return body.includes(entity.toLowerCase()) || body.includes(value);
        });
    });
}
/** 从视频详情页摘要里提取频道显示名，用于只补搜一次的列表统计页查询 */
function extractVideoChannelNames(items) {
    const out = [];
    const patterns = [
        /(?:^|\n)#{0,3}\s*(?:Channel|Author):\s*([^\n<>]+)/i,
        /^#\s*(.+?)'s Latest YouTube Videos/i,
    ];
    for (const item of items) {
        const text = item.title + "\n" + item.content;
        for (const re of patterns) {
            let m;
            re.lastIndex = 0;
            while ((m = re.exec(text)) !== null) {
                const value = m[1]
                    .replace(/\(verified\)/gi, "")
                    .replace(/[\[\]{}]/g, "")
                    .trim();
                if (value.length >= 2 &&
                    value.length <= 60 &&
                    !/^https?:/i.test(value) &&
                    !/^(youtube|油管)$/i.test(value) &&
                    !/^@?[A-Za-z0-9._-]+$/.test(value) &&
                    !out.some((v) => v.toLowerCase() === value.toLowerCase())) {
                    out.push(value);
                }
                if (out.length >= 1)
                    return out;
            }
        }
    }
    return out;
}
/**
 * 问题是否要求在某个视频页面/列表内取“播放量/观看最高”的条目。
 * 仅针对视频播放量口径（需要 vidIQ 那类列表汇总字段、禁止用单条详情页数字覆盖）。
 * 注意：不要把“获赞最高/点赞最高/排名第一的粉丝”这类定性题误判进来——
 * 它们问的是领域/昵称，不是视频列表的数值比较，套用列表口径会把模型带偏。
 */
function hasListSuperlativeIntent(query) {
    const viewSuperlative = /(播放量|播放次数|播放|观看(?:次數|次数|量)?(?:最高|最多)?|觀看(?:次數|次数|量)?(?:最高|最多)?|views?|most viewed|highest viewed|topped)/i;
    const scope = /(页|頁|列表|清單|栏目|欄目|榜单|榜單|主页|主頁|频道|頻道|视频|影片|videos?|channel|feed)/i;
    return viewSuperlative.test(query) && scope.test(query);
}
/** 搜索结果是否本身就是“列表汇总”证据（含最高/最低条目字段） */
const LIST_SUMMARY_RE = /(most viewed(?: in the sample)?|topped by|highest viewed|播放(?:量|次數|次数)?(?:最高|最多)|播放最高|观看(?:次數|次数|量)?(?:最高|最多)|觀看(?:次數|次数|量)?(?:最高|最多))/i;
/** 从列表汇总正文里抽出“最高条目”，只在有明确字段时抽取，不推断、不猜答案 */
function extractListHighlights(content) {
    const out = [];
    const patterns = [
        {
            re: /Most viewed in the sample:\s*[“"']?(.{1,140}?)[”"']?\s*\(([\d.,]+\s*[KMB]?)\s*views?/i,
            fmt: (m) => m[1].trim() + "（" + m[2] + " views）",
        },
        {
            re: /topped by\s*[“"']?(.{1,140}?)[”"']?\s*at\s*([\d.,]+\s*[KMB]?)\s*views?/i,
            fmt: (m) => m[1].trim() + "（" + m[2] + " views）",
        },
        {
            re: /播放(?:量|次數|次数)?(?:最高|最多)(?:的(?:视频|影片|条目))?[：:]?\s*[“"'「『]?(.{1,140}?)[”"'」』]?\s*[（(]\s*(?:约|約)?\s*([\d.,]+\s*(?:万|萬|亿|億|[KMB])?)\s*(?:次|views?)?/i,
            fmt: (m) => m[1].trim() + "（" + m[2] + "）",
        },
        {
            re: /(?:观看|觀看)(?:次數|次数|量)?(?:最高|最多)(?:的(?:视频|影片|条目))?[：:]?\s*[“"'「『]?(.{1,140}?)[”"'」』]?\s*[（(]\s*(?:约|約)?\s*([\d.,]+\s*(?:万|萬|亿|億|[KMB])?)\s*(?:次|views?)?/i,
            fmt: (m) => m[1].trim() + "（" + m[2] + "）",
        },
        {
            re: /(?:播放|观看|觀看)(?:量|次數|次数)?(?:最高|最多)(?:的(?:视频|影片|条目))?(?:是|為|为)[：:]?\s*[“"'「『](.{1,140}?)[”"'」』]/i,
            fmt: (m) => m[1].trim(),
        },
    ];
    for (const p of patterns) {
        let m;
        while ((m = p.re.exec(content)) !== null) {
            out.push(p.fmt(m));
            if (out.length >= 2)
                return Array.from(new Set(out));
        }
    }
    return Array.from(new Set(out));
}
/** 单条详情页不是题目点名的列表本身，只在列表最高类问题中做提示，不参与“最高条目”判定 */
function isSingleItemDetailUrl(url) {
    try {
        const u = new URL(url);
        const host = u.hostname.replace(/^www\./, "");
        const path = u.pathname;
        if (host === "youtu.be")
            return true;
        if (host.endsWith("youtube.com") && path === "/watch")
            return true;
        if (host.endsWith("bilibili.com") && /^\/video\//.test(path))
            return true;
        if (host.endsWith("zhihu.com") && /^\/question\//.test(path))
            return true;
    }
    catch {
        /* 非标准 URL 交给原逻辑处理 */
    }
    return false;
}
/**
 * 机构官网域名信号：.edu.cn/.ac.cn/.gov.cn/.org.cn 等权威后缀。
 * 从首轮结果里发现这类域名，才能安全地对"某机构 + 某期刊发表论文/某站点发布通知"
 * 这类题目做站内深挖——官网首页标题往往只有"发表论文"而不含主题词，需要站内检索。
 */
const AUTHORITY_DOMAIN_RE = /\.(edu|ac|gov|org|net)\.(cn|hk|tw|jp|uk|de|fr|au)$|\.(edu|ac|gov|org)$/i;
/** 查询里是否含"发表/论文/期刊/通知/公告/统计/官网"等需要深挖某个站点的意图信号 */
function hasDeepDiveIntent(query) {
    if (/(发表|发布|论文|期刊|学报|通知|公告|公示|统计|官网|官方网站|列表|名单|目录|收录|刊载| EI | SCI )/.test(query)) {
        return true;
    }
    // 出现连续英文大写词组（期刊名 / 机构英文名），如 "Expert Systems with Applications"，也是深挖信号
    return /[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,4}/.test(query);
}
/**
 * 提取查询里的机构核心词与期刊/站点词，用于构造 site: 短查询。
 * 例："长安大学信息工程学院曾在《Expert Systems with Applications》发表两篇论文"
 *   -> 机构词 ["长安大学", "信息工程学院", "长安大学信息工程学院"]
 *   -> 主题词 ["Expert Systems with Applications"]
 */
function siteQueryPieces(query) {
    const cleaned = query.replace(/[「」《》“”"'？?。,\s]+/g, " ").trim();
    const tokens = cleaned.split(" ").filter(Boolean);
    const orgs = [];
    for (const t of tokens) {
        if (/(大学|学院|学校|研究所|研究院|中心|公司|集团|图书馆|博物馆)/.test(t)) {
            orgs.push(t);
        }
    }
    // 连续英文词组（期刊名/机构英文名），至少两个词
    const topics = [];
    const enPhrase = /[A-Za-z][A-Za-z&.-]*(?:\s+[A-Za-z][A-Za-z&.-]*){1,6}/g;
    let m;
    while ((m = enPhrase.exec(cleaned)) !== null) {
        const p = m[0].trim();
        if (p.length >= 6)
            topics.push(p);
    }
    // 中文书名号里的主题词
    const bookRe = /《([^》]{2,40})》/g;
    while ((m = bookRe.exec(query)) !== null)
        topics.push(m[1].trim());
    return { orgs: Array.from(new Set(orgs)), topics: Array.from(new Set(topics)).slice(0, 3) };
}
/**
 * 站内深挖兜底：当查询带深挖意图、且首轮结果里出现权威机构域名时，
 * 用 "site:机构域名 + 机构词 + 期刊/主题词 + 发表/论文" 构造短查询再搜一次。
 * 完全按通用信号构造，不针对任何具体题目或域名。
 */
function buildSiteQueries(query, items) {
    // 先判断有没有明确的站内深挖意图。英文泛查询常会偶然出现两次同校域名，
    // 不能因此追加 site:域名 + “发表 论文” 这种无关查询，否则每个 web_search 都要多跑两轮。
    const strongIntent = hasDeepDiveIntent(query);
    const hasCjk = /[\u4e00-\u9fa5]/.test(query);
    const declaresIntent = /(通知|公告|公示|统计|名单|列表|目录|论文|发表|期刊|学术|paper|publication)/i.test(query);
    if (!hasCjk && !strongIntent)
        return [];
    if (!strongIntent && !declaresIntent)
        return [];
    const domainHits = new Map();
    for (const it of items) {
        try {
            const host = new URL(it.url).hostname.toLowerCase().replace(/^www\./, "");
            if (!AUTHORITY_DOMAIN_RE.test(host))
                continue;
            const parts = host.split(".");
            // 取注册域名：edu.cn/ac.cn 这类需要三段（chd.edu.cn）
            const suffix2 = parts.slice(-2).join(".");
            const reg = /^(edu|ac|gov|org|net)\.(cn|hk|tw|jp|uk|de|fr|au)$/.test(suffix2)
                ? parts.slice(-3).join(".")
                : suffix2;
            domainHits.set(reg, (domainHits.get(reg) || 0) + 1);
        }
        catch {
            /* 忽略异常 URL */
        }
    }
    if (domainHits.size === 0)
        return [];
    // 触发条件：查询带深挖意图词，或某个权威域名出现 >= 2 次（说明首轮已定位到具体机构站点）
    const focused = Array.from(domainHits.entries()).sort((a, b) => b[1] - a[1])[0];
    if (!strongIntent && focused[1] < 2)
        return [];
    const domains = new Set([focused[0]]);
    const { orgs, topics } = siteQueryPieces(query);
    const out = [];
    // 只对已知内容类型追加对应意图词，绝不把泛查询硬套成“发表 论文”。
    const intent = /(通知|公告|公示|统计|名单|列表|目录)/.test(query)
        ? "通知 公告"
        : /(论文|发表|期刊|学术|paper|publication)/i.test(query)
            ? "发表 论文"
            : "";
    if (!intent)
        return [];
    for (const d of domains) {
        const topic = topics[0] || "";
        const org = orgs[0] || "";
        // 只保留两条最聚焦的：机构+主题、主题+意图。太多会重复调用所有后端、浪费额度。
        if (org && topic)
            out.push(`site:${d} ${org} ${topic} ${intent}`.trim());
        if (topic)
            out.push(`site:${d} ${topic} ${intent}`.trim());
        if (out.length === 0)
            out.push(`site:${d} ${intent}`.trim());
    }
    return Array.from(new Set(out)).slice(0, 2);
}
const PLATFORM_HINTS = [
    { label: "知乎", test: /知乎|zhihu/i, domain: "zhihu.com", contentPath: "question" },
    { label: "微博", test: /微博|weibo/i, domain: "weibo.com", contentPath: "status" },
    { label: "抖音", test: /抖音|douyin/i, domain: "douyin.com", contentPath: "video" },
    { label: "YouTube", test: /youtube|油管/i, domain: "youtube.com", contentPath: "watch" },
];
/** 社交平台主页/榜单题：先用“精确昵称 + 平台站点”检索，再用通用短词兜底。 */
function buildEntityQueries(query) {
    // 模型明确给出 site: 限定查询时，原查询已经足够精确；再拆词扩写会把路径/域名拆成污染词。
    if (/\bsite:/i.test(query))
        return [];
    const platforms = PLATFORM_HINTS.filter((p) => p.test.test(query));
    let entities = extractEntities(query);
    if (entities.length === 0 && platforms.length > 0) {
        // 模型常把 @handle 写成裸词；没有引号也要能提取频道名做精确检索
        const reserved = new Set([
            "youtube", "videos", "video", "most", "viewed", "highest", "top", "list", "channel",
            "latest", "uploads", "views", "vidiq", "site", "www", "com", "the", "and", "for", "with",
        ]);
        const bareRe = /\b([A-Za-z][A-Za-z0-9._-]{4,})\b/g;
        const bare = [];
        let bm;
        while ((bm = bareRe.exec(query)) !== null) {
            const value = bm[1];
            if (!reserved.has(value.toLowerCase()))
                bare.push(value);
            if (bare.length >= 2)
                break;
        }
        entities = bare;
    }
    if (entities.length === 0)
        return [];
    const intent = query
        .replace(/[「」“”"']/g, " ")
        .replace(/知乎|微博|抖音|YouTube|油管|大\s*V|博主|频道|个人主页|获赞最高|最高赞|回答|涉及什么领域|粉丝互动榜|播放量最高|播放量|视频|是什么|？|\?/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const out = [];
    const listIntent = hasListSuperlativeIntent(query);
    const socialIntent = hasSocialLeaderboardIntent(query);
    const videoIntent = /视频|影片|播放|video/i.test(query);
    const period = extractPeriodLabel(query);
    for (const rawEntity of entities) {
        // 昵称里的 emoji/装饰符会让部分搜索引擎整条查询失配（如“🌸”）；检索词只保留可读字符。
        const entity = rawEntity.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "").trim();
        if (!entity)
            continue;
        if (platforms.length === 0) {
            out.push(`"${entity}"`);
            if (listIntent)
                out.push(`"${entity}" 列表 最高`);
            continue;
        }
        for (const p of platforms) {
            const bareEntity = entity.replace(/^@/, "");
            // 自然语序的“实体 + 平台”常能直接被搜索引擎识别为主页/内容页；site: 只作为第二路补充。
            out.push(`"${entity}" ${p.label}`);
            out.push(`site:${p.domain} "${entity}"`);
            out.push(`${bareEntity} ${p.label}`.trim());
            out.push(`"${entity}" ${p.label} 主页`.trim());
            // 列表最高类问题明确禁止用单条详情页覆盖列表口径；详情页入口只保留给普通主页检索。
            if (!(listIntent && videoIntent))
                out.push(`site:${p.domain}/${p.contentPath} "${entity}"`);
            if (p.label === "YouTube" && /^[A-Za-z0-9._-]{2,}$/.test(bareEntity)) {
                out.push(`site:youtube.com/@${bareEntity}/videos`);
                out.push(`youtube.com/@${bareEntity}/videos`);
                // 旧频道可能仍以 /user/ 或 /c/ 路径被搜索索引收录；这些仍是 YouTube 官方域名。
                out.push(`site:youtube.com/user/${bareEntity}/videos`);
                out.push(`site:youtube.com/c/${bareEntity}/videos`);
            }
            // 列表内最高类问题：补中文与统计页常用英文短查询，让列表镜像/统计页更容易被命中
            if (listIntent && videoIntent) {
                out.push(`"${entity}" 影片 播放量 最高`);
                out.push(`"${entity}" 视频 播放量 最高`);
                out.push(`"${entity}" recent uploads most viewed`);
                out.push(`"${entity}" videos most viewed`);
            }
            if (socialIntent) {
                const when = period ? `${period} ` : "";
                out.push(`"${entity}" ${when}粉丝互动榜 第一 粉丝昵称`);
                out.push(`"${entity}" ${when}互动榜 名单 截图`);
                out.push(`"${entity}" ${p.label} ${when}榜首 粉丝名单`);
            }
            out.push(`"${entity}" ${p.label} ${intent}`.trim());
        }
    }
    const fallbackCap = process.env.HARNESS_BENCH_MODE === "1" ? 4 : 8;
    return Array.from(new Set(out.filter((q) => q.length >= 4))).slice(0, fallbackCap);
}
/** 判断问题是否属于强时效/热门榜单类查询 */
function isTimeSensitive(query) {
    return /(最新|最近|今天|今日|今晚|本周|这周|本月|今年|热门|热搜|排行|排名|榜单|爆款|新闻|发布会|赛程|比分|票房|销量|人气|趋势)/.test(query);
}
/** 给热门/最新类查询补充当前年份和“最新”，提高免费搜索后端的时效性 */
function enhanceQuery(query) {
    const year = new Date().getFullYear();
    const q = query.trim().replace(/\s+/g, " ");
    if (!isTimeSensitive(q))
        return q;
    let result = q;
    if (!new RegExp(String(year)).test(result))
        result += " " + year;
    if (!/(最新|近期|最近)/.test(result))
        result += " 最新";
    return result;
}
/** 解析模型传入的 days / freshness 参数，例如 7、week、month */
function parseDays(args) {
    const raw = args.days !== undefined ? args.days : args.freshness !== undefined ? args.freshness : args.time_range;
    if (raw === undefined || raw === null || raw === "")
        return undefined;
    if (typeof raw === "number" && isFinite(raw)) {
        return Math.min(Math.max(Math.floor(raw), 1), 365);
    }
    const value = String(raw).trim().toLowerCase();
    const named = { day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30, year: 365 };
    if (named[value])
        return named[value];
    const number = Number(value);
    if (isFinite(number) && number > 0) {
        return Math.min(Math.floor(number), 365);
    }
    const matched = value.match(/(\d+)\s*(天|日|周|星期|个月|月|年)/);
    if (matched) {
        const n = Number(matched[1]);
        const unit = matched[2];
        const multiplier = unit === "周" || unit === "星期" ? 7 : unit === "个月" || unit === "月" ? 30 : unit === "年" ? 365 : 1;
        return Math.min(Math.max(n * multiplier, 1), 365);
    }
    return undefined;
}
/** 从 URL 中提取来源域名，方便模型和用户判断权威性 */
function domainOf(url) {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    }
    catch {
        return "";
    }
}
/** 相关性阈值文案，用于结果头部展示 */
function minScoreLabel() {
    const raw = Number(process.env.SEARCH_MIN_SCORE);
    if (!isFinite(raw))
        return 0.2;
    return Math.max(0, Math.min(1, raw));
}
/** 从检索词中取人物名：优先引号/@ 实体，否则取第一个非平台/非栏目的实词。 */
function extractPersonNameFromQuery(query) {
    const quoted = extractEntities(query)[0];
    if (quoted)
        return quoted;
    const tokens = query
        .replace(/["“”'「」]/g, " ")
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const generic = /^(site:|https?:|www\.|zhihu\.com|知乎|主页|个人主页|粉丝|关注者|回答|最高|最高赞|获赞|赞同|大\s*V|people|profile)$/i;
    const picked = tokens.find((t) => t.length >= 2 && t.length <= 30 && !generic.test(t));
    return picked || "";
}
/** 从搜索结果摘要中提取“同名人物”的其他职业身份，用于补充检索并消歧。 */
function extractOccupationRoleHints(items) {
    const text = items.map((it) => (it.title || "") + "\n" + (it.content || "")).join("\n").replace(/\s+/g, "");
    const subject = "数学|物理|化学|生物|语文|英语|考研|法律|医学|金融|编程|科普|历史|地理";
    const roleSuffix = "老师|教师|教授|律师|医生|讲师";
    const roles = [];
    const re = new RegExp(`((?:高中|初中|中学|大学)?(?:${subject})(?:${roleSuffix}))`, "g");
    let m;
    while ((m = re.exec(text)) !== null) {
        const role = m[1].trim();
        if (role && !roles.includes(role))
            roles.push(role);
    }
    return roles.slice(0, 2);
}
/** 从候选结果里提取高频学科词，作为同名人物消歧的补充检索词。 */
function extractSubjectHints(items) {
    const text = items.map((it) => (it.title || "") + "\n" + (it.content || "")).join("\n");
    const subjects = ["物理", "数学", "化学", "生物", "语文", "英语", "考研", "法律", "医学", "金融", "编程", "科普"];
    return subjects
        .map((s) => ({ s, n: (text.match(new RegExp(s, "g")) || []).length }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .slice(0, 2)
        .map((x) => x.s);
}
/** 搜索结果是否提示存在同名人物/另一个更知名的身份。 */
function hasSameNameHint(items) {
    const text = items.map((it) => (it.title || "") + "\n" + (it.content || "")).join("\n");
    return /有很多人叫|同名|重名|比较火的应该是|另一个.{0,12}(?:账号|老师|博主)/.test(text);
}
/**
 * web_search 工具（多搜索后端融合）
 * - 自动识别热门/最新类查询并补充年份与时效参数；
 * - 多后端并发聚合、URL 去重、故障转移；
 * - 输出标题、真实链接、来源域名、发布时间与摘要。
 */
exports.webSearchTool = {
    name: "web_search",
    description: "多后端融合联网检索（Bocha / Bing / DuckDuckGo，自动聚合去重与故障转移），返回标题、真实链接、来源域名、发布时间和正文摘要；需要实时资料、热门榜单、新闻、价格、赛程或最新信息时使用",
    parameters: {
        query: "检索关键词，热门问题可包含年份、榜单、官方、最新等词",
        limit: "返回条数，默认 8，最大 10",
        days: "可选，只检索最近 N 天，例如 7、30；也可传 freshness=week/month",
    },
    async run(args) {
        var _a;
        const originalQuery = String(args.query || "").trim();
        if (!originalQuery) {
            return { ok: false, content: "", error: "缺少参数 query" };
        }
        const excluded = ((_a = (0, query_planner_1.getActiveBenchSearchPlan)()) === null || _a === void 0 ? void 0 : _a.excluded_entities) || [];
        if ((0, query_plan_utils_1.findExcludedEntityInQuery)(originalQuery, excluded))
            return { ok: false, content: "", error: "搜索词包含题面排除对象" };
        const enhanced = enhanceQuery(originalQuery);
        const query = (0, query_plan_utils_1.findExcludedEntityInQuery)(enhanced, excluded) ? originalQuery : enhanced;
        let limit = Number(args.limit);
        if (!limit || limit < 1)
            limit = 8;
        if (limit > 10)
            limit = 10;
        let days = parseDays(args);
        if (!days && isTimeSensitive(originalQuery))
            days = 30;
        const periodDays = freshnessDaysForQuery(originalQuery);
        if (periodDays && (!days || periodDays > days))
            days = periodDays;
        const deadline = typeof args.__deadlineMs === "number" ? args.__deadlineMs : Date.now() + 17000;
        const supplement = async (queries, opts) => {
            if (!queries.length || deadline - Date.now() < 1200)
                return [];
            const completed = [];
            const jobs = queries.slice(0, 2).map(async (q) => { try {
                const v = await (0, search_1.multiSearch)(q, limit, opts);
                completed.push(v);
            }
            catch { } });
            try {
                await (0, deadline_1.within)(() => Promise.all(jobs), Math.min(6000, deadline - Date.now() - 100), "补充检索");
            }
            catch { }
            return completed.slice();
        };
        const result = await (0, search_1.multiSearch)(query, limit, { days });
        // 有效性兜底：若所有结果都没达到相关性阈值（多被拆词成单字百科等无关页），
        // 自动用核心实体短查询再检索一次，把更相关的结果排在前面。
        const threshold = (0, search_1.minRelevanceScore)();
        const bestScore = result.items.reduce((m, it) => Math.max(m, typeof it.score === "number" ? it.score : 0), 0);
        let simplifiedUsed = [];
        // 含明确昵称/频道名的社交题：无论主检索看起来是否过线，都补一轮精确站点检索；
        // 其余普通问题只在主检索全部低于阈值时，才缩短为核心实体词兜底。
        const entityQueries = buildEntityQueries(originalQuery);
        const siteQueries = buildSiteQueries(originalQuery, result.items);
        // 优先级：社交实体精确检索 > 站内深挖 > 短词兜底
        // 第一轮所有后端都失败/超时（例如预检代理环境网络受限）时，不再发起补充检索，
        // 否则多轮 9 秒超时会把单次 web_search 拖到几十秒，直接把 preflight 撑爆。
        const anyBackendSucceeded = result.outcomes.some((o) => o.ok);
        const proxiedBench = process.env.HARNESS_BENCH_MODE === "1" &&
            Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
        let fallbackQueries;
        if (!anyBackendSucceeded || proxiedBench) {
            fallbackQueries = [];
        }
        else if (entityQueries.length > 0 && (result.items.length < 3 || bestScore < Math.max(threshold, 0.45))) {
            fallbackQueries = entityQueries;
        }
        else if (siteQueries.length > 0 && (result.items.length < 3 || bestScore < Math.max(threshold, 0.45))) {
            fallbackQueries = siteQueries;
        }
        else {
            // 英文查询拆成单词后会被后端拆散成无关结果，且多跑几轮非常耗时；只对中文查询做短词兜底。
            const canSimplify = threshold > 0 && bestScore < threshold && /[\u4e00-\u9fa5]/.test(originalQuery);
            fallbackQueries = canSimplify ? buildSimplifiedQueries(originalQuery) : [];
        }
        fallbackQueries = (0, query_plan_utils_1.filterExcludedQueries)(fallbackQueries, excluded);
        let allCandidates = result.items;
        if (fallbackQueries.length > 0) {
            const extras = await supplement(fallbackQueries, { days });
            const seen = new Set();
            const merged = [];
            for (const extra of extras) {
                for (const item of extra.items) {
                    if (!seen.has(item.url)) {
                        seen.add(item.url);
                        merged.push(item);
                    }
                }
                result.outcomes.push(...extra.outcomes);
            }
            for (const item of result.items) {
                if (!seen.has(item.url)) {
                    seen.add(item.url);
                    merged.push(item);
                }
            }
            allCandidates = merged;
            result.items = (0, search_1.rankByRelevance)(originalQuery, merged, Math.max(limit, 5));
            simplifiedUsed = fallbackQueries;
        }
        // 同名人物消歧：摘要提示存在同名/更知名身份，或查询指向知乎个人主页资料/身份时，
        // 按候选摘要中的职业身份补搜，拿到其他同名主页再交给模型比较。
        const zhihuProfileCandidates = /知乎/i.test(originalQuery) &&
            /(主页|简介|身份|职业|认证|资料|介绍)/.test(originalQuery) &&
            allCandidates.some((it) => /zhihu\.com\/people\//i.test(it.url || ""));
        if (/知乎/i.test(originalQuery) && (hasSameNameHint(allCandidates) || zhihuProfileCandidates)) {
            const name = extractPersonNameFromQuery(originalQuery);
            const roles = extractOccupationRoleHints(allCandidates);
            const subjectHints = extractSubjectHints(allCandidates);
            const identityTerms = Array.from(new Set([...roles, ...subjectHints])).slice(0, 3);
            if (name && identityTerms.length > 0) {
                const identityQueries = identityTerms
                    .map((term) => `${name} ${term} 知乎`)
                    .filter((q, idx, arr) => arr.indexOf(q) === idx && !(0, query_plan_utils_1.findExcludedEntityInQuery)(q, excluded));
                try {
                    const extras = await supplement(identityQueries, { days });
                    const seen = new Set(allCandidates.map((it) => it.url));
                    const fresh = [];
                    for (const extra of extras) {
                        for (const item of extra.items) {
                            if (!seen.has(item.url)) {
                                seen.add(item.url);
                                fresh.push(item);
                            }
                        }
                        result.outcomes.push(...extra.outcomes);
                    }
                    if (fresh.length > 0) {
                        allCandidates = [...fresh, ...allCandidates];
                        result.items = (0, search_1.rankByRelevance)(originalQuery, allCandidates, Math.max(limit, 5));
                        result.outcomes.push({
                            name: "multi-search",
                            label: "同名身份补搜",
                            ok: true,
                            count: fresh.length,
                            items: fresh,
                        });
                        simplifiedUsed.push(...identityQueries);
                    }
                }
                catch {
                    /* 同名补搜失败不影响主结果 */
                }
            }
        }
        // 列表最高类且首轮无有效汇总证据：用频道显示名补搜一次统计页，只走单个后端避免拖慢所有查询
        const listScopeIntent = hasListSuperlativeIntent(originalQuery) || hasListSuperlativeIntent(query);
        const videoScopeIntent = /视频|影片|播放|观看|觀看|video|youtube/i.test(originalQuery);
        const summaryAlreadyFound = allCandidates.some((it) => isRelevantListSummary(it, originalQuery));
        if (!summaryAlreadyFound && listScopeIntent && videoScopeIntent) {
            const handleMatch = /@([A-Za-z0-9._-]{2,})/.exec(originalQuery);
            const handle = handleMatch ? handleMatch[1].toLowerCase() : "";
            const nameCandidates = handle
                ? allCandidates.filter((it) => (it.content + "\n" + it.url).toLowerCase().includes(handle))
                : allCandidates;
            const displayName = extractVideoChannelNames(nameCandidates)[0];
            const statsTerm = displayName || handle;
            if (statsTerm) {
                const statsQueries = (0, query_plan_utils_1.filterExcludedQueries)([
                    `"${statsTerm}" most viewed YouTube videos`,
                    `"${statsTerm}" Social Blade vidIQ Playboard top videos`,
                ], excluded);
                try {
                    const extras = await supplement(statsQueries, {});
                    const seen = new Set(allCandidates.map((it) => it.url));
                    const fresh = [];
                    for (const extra of extras) {
                        for (const item of extra.items) {
                            if (!seen.has(item.url)) {
                                seen.add(item.url);
                                fresh.push(item);
                            }
                        }
                        result.outcomes.push(...extra.outcomes);
                    }
                    if (fresh.length > 0) {
                        allCandidates = [...allCandidates, ...fresh];
                        result.items = (0, search_1.rankByRelevance)(originalQuery, allCandidates, Math.max(limit, 5));
                        result.outcomes.push({
                            name: "multi-search",
                            label: "列表统计页补搜",
                            ok: true,
                            count: fresh.length,
                            items: fresh,
                        });
                        simplifiedUsed.push(...statsQueries);
                    }
                }
                catch {
                    /* 补搜失败不影响主结果 */
                }
            }
        }
        // 社交粉丝/互动榜单常以截图发布；正文检索不到题干实体时，补图片搜索候选，供 read_image OCR。
        if (hasSocialLeaderboardIntent(originalQuery) && !hasSocialTextEvidence(allCandidates, originalQuery)) {
            const entity = extractEntities(originalQuery)[0];
            if (entity) {
                const period = extractPeriodLabel(originalQuery);
                const imageQuery = [entity, period, "微博 互动榜 截图"].filter(Boolean).join(" ");
                try {
                    const images = await (0, image_search_1.searchImages)(imageQuery, 3);
                    for (const img of images)
                        (0, search_1.registerBenchSearchResultUrl)(img.url);
                    const imageItems = images.map((img, index) => ({
                        title: `[榜单截图候选 ${index + 1}]`,
                        url: img.url,
                        content: "该图片可能是榜单截图；调用 read_image 传入此 URL，hint 填“粉丝昵称 第一名 互动榜”。",
                        source: "image-search",
                    }));
                    if (imageItems.length > 0) {
                        allCandidates = [...imageItems, ...allCandidates];
                        result.items = [...imageItems, ...result.items].slice(0, Math.max(limit, 5));
                        result.outcomes.push({
                            name: "image-search",
                            label: "社交榜单截图补搜",
                            ok: true,
                            count: imageItems.length,
                            items: imageItems,
                        });
                        simplifiedUsed.push(imageQuery);
                    }
                }
                catch {
                    /* 图片补搜失败不影响正文检索结果 */
                }
            }
        }
        // “列表内最高”类问题：显式列表汇总证据即使相关度低也必须保留，否则会被详情视频挤掉
        if (hasListSuperlativeIntent(originalQuery) || hasListSuperlativeIntent(query)) {
            const boosted = allCandidates.filter((it) => isRelevantListSummary(it, originalQuery));
            if (boosted.length > 0) {
                const boostedUrls = new Set(boosted.map((it) => it.url));
                result.items = [...boosted, ...result.items.filter((it) => !boostedUrls.has(it.url))].slice(0, Math.max(limit, 5));
            }
        }
        if (result.outcomes.length === 0) {
            return {
                ok: false,
                content: "",
                error: "没有可用的搜索后端：请配置 TAVILY_API_KEY，或在 .env 中用 SEARCH_BACKENDS 启用免费后端 bing / duckduckgo",
            };
        }
        if (result.items.length === 0) {
            const detail = result.outcomes
                .map((o) => "- " + o.label + "：" + (o.ok ? "未返回结果" : "失败：" + o.error))
                .join("\n");
            return { ok: false, content: "", error: "所有搜索后端均未返回结果：\n" + detail };
        }
        const status = result.outcomes
            .map((o) => o.name + "(" + (o.ok ? o.count + " 条" : "失败") + ")")
            .join("、");
        const headParts = ["检索词：" + query];
        if (query !== originalQuery)
            headParts.push("原词：" + originalQuery);
        headParts.push("检索策略：" + result.strategy);
        headParts.push("相关性过滤：" + (minScoreLabel() > 0 ? "已启用" : "已关闭"));
        headParts.push("后端状态：" + status);
        if (days)
            headParts.push("时效范围：近 " + days + " 天");
        if (simplifiedUsed.length > 0)
            headParts.push("自动补充检索：" + simplifiedUsed.join("、"));
        if (hasListSuperlativeIntent(query)) {
            headParts.push("本题比较口径：只在题目点名的同一页面/列表条目内比较；单条详情页或其他栏目数字不得混用");
            const highlights = Array.from(new Set(result.items
                .filter((it) => isRelevantListSummary(it, originalQuery))
                .flatMap((it) => extractListHighlights(it.content)))).slice(0, 2);
            if (highlights.length > 0) {
                headParts.push("列表内最高条目：" + highlights.join("；") + "（本题按此作答，勿用单条详情页数字覆盖）");
            }
            else {
                headParts.push("列表内最高条目：未检索到；本题不得用单条详情页或其他栏目数字推断最高条目");
            }
        }
        const head = headParts.join("；");
        const body = result.items
            .map((it, i) => {
            const hasListIntent = hasListSuperlativeIntent(originalQuery) || hasListSuperlativeIntent(query);
            const isListSummary = hasListIntent && isRelevantListSummary(it, originalQuery);
            const detailTag = hasListIntent && !isListSummary && isSingleItemDetailUrl(it.url)
                ? "[单条详情页，禁止用于列表最高判断] "
                : "";
            const lines = [
                i + 1 + ". " + (isListSummary ? "[列表汇总] " : detailTag) + "[" + it.source + "] " + it.title,
            ];
            const meta = [];
            const domain = domainOf(it.url);
            if (domain)
                meta.push(domain);
            if (it.publishedAt)
                meta.push(it.publishedAt);
            if (it.score !== undefined)
                meta.push("相关度 " + Math.round(it.score * 100) + "%");
            if (meta.length > 0)
                lines.push("   来源：" + meta.join(" · "));
            lines.push("   链接：" + it.url);
            if (it.content)
                lines.push("   摘要：" + it.content);
            return lines.join("\n");
        })
            .join("\n\n");
        return { ok: true, content: head + "\n\n" + body };
    },
};
