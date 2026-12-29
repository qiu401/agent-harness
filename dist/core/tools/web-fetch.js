"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.webFetchTool = void 0;
const deadline_1 = require("../deadline");
const node_fetch_1 = __importStar(require("node-fetch"));
const web_fetch_utils_1 = require("./web-fetch-utils");
const dns_1 = __importDefault(require("dns"));
const http_1 = __importDefault(require("http"));
const https_1 = __importDefault(require("https"));
const tls_1 = __importDefault(require("tls"));
const extract_1 = require("../pdf/extract");
const proxy_1 = require("../proxy");
const index_1 = require("./search/index");
const html_util_1 = require("./search/html-util");
const network_audit_1 = require("../network-audit");
const weibo_browser_1 = require("./weibo-browser");
const douyin_browser_1 = require("./douyin-browser");
const viewstats_1 = require("./viewstats");
const web_search_1 = require("./web-search");
// 部分云主机的 DNS 顺序会把不可用的 IPv6 排前面；Node 22 默认 verbatim 会先试 IPv6，直接挂到超时。
dns_1.default.setDefaultResultOrder("ipv4first");
/** 同一页面内的内容图片才返回；第三方 CDN 签名图仍不进入 Bench 轨迹。 */
function isSameSiteUrl(imageUrl, pageUrl) {
    try {
        const image = new URL(imageUrl);
        const page = new URL(pageUrl);
        return (image.hostname === page.hostname ||
            image.hostname.endsWith("." + page.hostname) ||
            page.hostname.endsWith("." + image.hostname));
    }
    catch {
        return false;
    }
}
function fetchUrlKey(rawUrl) {
    try {
        const url = new URL(rawUrl);
        url.hash = "";
        for (const key of ["utm_source", "utm_medium", "utm_campaign", "spm", "from"]) {
            url.searchParams.delete(key);
        }
        let result = url.toString();
        return result.endsWith("/") ? result.slice(0, -1) : result;
    }
    catch {
        return rawUrl;
    }
}
/** 同一进程内已经抓取过的 URL；缓存完整正文，允许换关键词时直接在本地全文里重新定位。 */
const fetchedUrlKeys = new Set();
const fetchedPageCache = new Map();
// 社交站点浏览器接口（例如 m.weibo.cn/api/container/getIndex）换参数重试仍可能只返回空壳；
// 同一 host+path 连续两次无正文就熔断，避免模型换 containerid 反复等十几秒。
const socialEndpointFailures = new Map();
function socialEndpointKey(rawUrl) {
    try {
        const u = new URL(rawUrl);
        return u.hostname.toLowerCase() + u.pathname.replace(/\/+$/, "");
    }
    catch {
        return "";
    }
}
function isSocialShellText(text) {
    return /Sina Visitor System|没有解析到帖子正文|接口返回异常|请先登录|登录后查看/i.test(String(text || ""));
}
/** Bench 模式下先探测目标站证书，避免 Runner 的 HTTPS 审计代理因坏证书中断整轮。 */
const httpsCertState = new Map();
async function hasInvalidHttpsCertificate(rawUrl) {
    if (process.env.HARNESS_BENCH_MODE !== "1")
        return false;
    let u;
    try {
        u = new URL(rawUrl);
    }
    catch {
        return false;
    }
    if (u.protocol !== "https:")
        return false;
    const host = u.hostname.toLowerCase();
    if (!host || /^(localhost|127\.|\[?::1\]?)/i.test(host))
        return false;
    if (httpsCertState.get(host) === true)
        return true;
    const verdict = await new Promise((resolve) => {
        let done = false;
        let sock;
        const finish = (value) => {
            if (done)
                return;
            done = true;
            try {
                sock === null || sock === void 0 ? void 0 : sock.destroy();
            }
            catch {
                /* ignore */
            }
            resolve(value);
        };
        sock = tls_1.default.connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
            try {
                const cert = sock === null || sock === void 0 ? void 0 : sock.getPeerCertificate();
                const hasCert = Boolean(cert && Object.keys(cert).length > 0);
                const invalid = hasCert && (!(sock === null || sock === void 0 ? void 0 : sock.authorized) || Boolean(sock === null || sock === void 0 ? void 0 : sock.authorizationError));
                finish(invalid ? true : false);
            }
            catch {
                finish(undefined);
            }
        });
        sock.setTimeout(2500, () => finish(undefined));
        sock.on("error", () => finish(undefined));
    });
    if (verdict !== undefined)
        httpsCertState.set(host, verdict);
    return verdict === true;
}
function describeError(err) {
    if (!err)
        return "未知错误";
    const pieces = [String(err.message || err || "")];
    if (err.type)
        pieces.push("type=" + err.type);
    if (err.code)
        pieces.push("code=" + err.code);
    if (err.details)
        pieces.push("details=" + JSON.stringify(err.details));
    if (err.reason && typeof err.reason === "object")
        pieces.push("reason=" + describeError(err.reason));
    return pieces.filter(Boolean).join(" | ");
}
/** DeepSeek 官方网页阅读接口：先取得干净正文，失败或正文过短时再走本地抓取链路。 */
async function fetchViaDeepSeekReader(url, timeoutMs) {
    const apiKey = process.env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_SEARCH_API_KEY || "";
    if (!apiKey)
        return null;
    const endpoint = "https://api.deepseek.com/v1/tools/fetch";
    const res = await (0, node_fetch_1.default)(endpoint, {
        method: "POST",
        headers: {
            Authorization: "Bearer " + apiKey,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ url }),
        agent: (0, proxy_1.proxyAgentForUrl)(endpoint),
        timeout: Math.max(3000, timeoutMs),
    });
    if (!res.ok)
        return null;
    const data = (await res.json());
    const content = typeof (data === null || data === void 0 ? void 0 : data.content) === "string" ? data.content : "";
    if (!content.trim())
        return null;
    return {
        title: typeof (data === null || data === void 0 ? void 0 : data.title) === "string" ? data.title : "",
        url: typeof (data === null || data === void 0 ? void 0 : data.url) === "string" ? data.url : url,
        content,
    };
}
/**
 * 有些站点对搜索页/列表页先返回“请点击继续”的过渡页（429/403），表单里是几个 hidden 字段
 * 加一个 submit 按钮，提交后种 session cookie 再 302 到结果页。这里自动完成这一步。
 */
async function followContinueForm(url, html, options, extra) {
    const cleanText = (input) => decodeHtmlEntities(input.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    const elementParts = (tag) => {
        const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag);
        const typeM = /\btype\s*=\s*["']([^"']+)["']/i.exec(tag);
        const valueM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag);
        const isButton = /<button\b/i.test(tag);
        const inner = tag
            .replace(/^<button\b[^>]*>/i, "")
            .replace(/<\/button>\s*$/i, "");
        return {
            name: nameM ? nameM[1] : "",
            type: (typeM ? typeM[1] : isButton ? "submit" : "").toLowerCase(),
            value: cleanText(valueM ? valueM[1] || inner : inner),
        };
    };
    const isContinue = (name, value) => /continue|proceed|press button|confirm|agree|继续|继续访问/i.test(`${value || ""} ${name || ""}`);
    // 有些过渡页不是 <input type=submit>，而是 <button> 或直接一个继续链接；三种都要覆盖。
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = anchorRe.exec(html)) !== null) {
        const text = cleanText(am[2]);
        if (isContinue("", text) || isContinue("", am[1])) {
            const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(am[1]);
            if (hrefM) {
                try {
                    const nextUrlObj = new URL(decodeHtmlEntities(hrefM[1]), url);
                    if (nextUrlObj.protocol === "http:" && url.startsWith("https://")) {
                        nextUrlObj.protocol = "https:";
                    }
                    const next = nextUrlObj.toString();
                    const headers = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*", Referer: new URL(url).origin + "/" };
                    return await nativeFetchDirect(next, { ...(extra ? { ...options, ...extra } : options), headers, method: "GET" });
                }
                catch {
                    /* 链接不可解析则继续找表单 */
                }
            }
        }
    }
    const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
    let chosenAttrs = "";
    let chosenBody = "";
    let submitName = "";
    let submitValue = "";
    let fm;
    while ((fm = formRe.exec(html)) !== null) {
        const tags = [
            ...(fm[2].match(/<input\b[^>]*>/gi) || []),
            ...(fm[2].match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || []),
        ];
        for (const tag of tags) {
            const p = elementParts(tag);
            if (p.type === "submit" && isContinue(p.name, p.value)) {
                chosenAttrs = fm[1];
                chosenBody = fm[2];
                submitName = p.name;
                submitValue = p.value || "Continue";
                break;
            }
        }
        if (chosenBody)
            break;
    }
    if (!chosenBody)
        return null;
    const params = new URLSearchParams();
    try {
        const u = new URL(url);
        u.searchParams.forEach((v, k) => params.set(k, v));
    }
    catch {
        return null;
    }
    const tags = [
        ...(chosenBody.match(/<input\b[^>]*>/gi) || []),
        ...(chosenBody.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || []),
    ];
    for (const tag of tags) {
        const p = elementParts(tag);
        if (!p.name)
            continue;
        if (p.type === "submit")
            continue;
        params.set(p.name, p.value);
    }
    if (submitName)
        params.set(submitName, submitValue);
    const actionM = /\baction\s*=\s*["']([^"']*)["']/i.exec(chosenAttrs);
    let actionUrl = url;
    if (actionM && actionM[1]) {
        try {
            actionUrl = new URL(decodeHtmlEntities(actionM[1]), url).toString();
        }
        catch {
            actionUrl = url;
        }
    }
    const methodM = /\bmethod\s*=\s*["']([^"']+)["']/i.exec(chosenAttrs);
    const method = (methodM ? methodM[1] : "GET").toUpperCase();
    const headers = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*", Referer: new URL(url).origin + "/" };
    const baseOptions = extra ? { ...options, ...extra } : options;
    let nextUrl = actionUrl;
    let body;
    if (method === "POST") {
        body = params.toString();
        headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    }
    else {
        const sep = actionUrl.indexOf("?") >= 0 ? "&" : "?";
        nextUrl = actionUrl + sep + params.toString();
    }
    // 过渡表单提交也走原生直连：node-fetch 在云主机上可能把提交请求的底层错误吞成空 message。
    const r = await nativeFetchDirect(nextUrl, { ...baseOptions, headers, method, body });
    return r.ok ? r : null;
}
/**
 * 公共文本代理兜底：部分云服务器的出口 IP 会被目标站直接丢包/超时，
 * 直连、换 UA、换 IPv4/IPv6 都不通时，经公共 CORS 代理取原始 HTML。
 */
async function fetchViaPublicTextProxy(url) {
    if (process.env.HARNESS_BENCH_MODE === "1")
        return null;
    const makeResponse = (html) => {
        if (html.trim().length < 80 || /^error code: 5\d\d/i.test(html.trim()))
            return null;
        if (/Press button to continue/i.test(html))
            return null;
        return new node_fetch_1.Response(html, {
            status: 200,
            statusText: "OK",
            headers: { "content-type": "text/html; charset=utf-8" },
        });
    };
    const encoded = encodeURIComponent(url);
    // 1) raw 接口：直接返回原站正文，覆盖大多数静态/详情页
    try {
        const target = "https://api.allorigins.win/raw?url=" + encoded;
        const r = await (0, node_fetch_1.default)(target, {
            headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html,*/*" },
            timeout: 15000,
            agent: (0, proxy_1.proxyAgentForUrl)(target),
        });
        if (r.ok) {
            const html = await r.text();
            const out = makeResponse(html);
            if (out)
                return out;
        }
    }
    catch {
        /* 继续试 JSON 接口 */
    }
    // 2) get 接口：返回 {"contents": html}，有些页面 raw 失败但 get 可命中缓存
    try {
        const target = "https://api.allorigins.win/get?url=" + encoded;
        const r = await (0, node_fetch_1.default)(target, {
            headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json,*/*" },
            timeout: 15000,
            agent: (0, proxy_1.proxyAgentForUrl)(target),
        });
        if (r.ok) {
            const raw = await r.text();
            try {
                const data = JSON.parse(raw);
                const html = String((data && (data.contents || data.content)) || "");
                const out = makeResponse(html);
                if (out)
                    return out;
            }
            catch {
                /* 非 JSON 响应则放弃 */
            }
        }
    }
    catch {
        /* 代理不可用 */
    }
    return null;
}
/**
 * node-fetch 2.7 在部分 Node 22 云主机上会把底层错误吞成空 message；
 * 直连兜底时用原生 http(s) 发请求，既能强制 IPv4，也能把 err.code / syscall / address 保留下来。
 * 这里只做工具内部需要的最小响应对象：status、headers.get、arrayBuffer、text。
 */
function nativeFetchDirect(targetUrl, options) {
    return new Promise((resolve, reject) => {
        const proxyAgent = options && options.agent;
        (0, network_audit_1.recordNetworkAudit)("native-direct", {
            url: targetUrl,
            method: String((options && options.method) || "GET"),
            ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
            note: "native direct request start",
        });
        const cookies = {};
        const doRequest = (current, redirects, referer, currentMethod, currentBody) => {
            const u = new URL(current);
            const mod = u.protocol === "http:" ? http_1.default : https_1.default;
            const method = (currentMethod || options.method || "GET").toUpperCase();
            const headers = { ...(options.headers || {}) };
            headers["Accept-Encoding"] = "identity";
            if (referer)
                headers.Referer = referer;
            const cookie = Object.values(cookies).join("; ");
            if (cookie)
                headers.Cookie = cookie;
            const req = mod.request(u, { method, headers, family: 4, timeout: 15000, agent: options.agent }, (res) => {
                const chunks = [];
                res.on("data", (chunk) => chunks.push(chunk));
                res.on("end", () => {
                    const location = res.headers.location;
                    const preserveBody = [307, 308].includes(res.statusCode || 0);
                    if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && location && redirects < 5) {
                        const nextObj = new URL(location, current);
                        if (nextObj.protocol === "http:" && current.startsWith("https://")) {
                            nextObj.protocol = "https:";
                        }
                        const next = nextObj.toString();
                        const nextMethod = preserveBody ? method : "GET";
                        const nextBody = preserveBody ? currentBody : undefined;
                        return doRequest(next, redirects + 1, current, nextMethod, nextBody);
                    }
                    const buf = Buffer.concat(chunks);
                    for (const raw of res.headers["set-cookie"] || []) {
                        const m = /^\s*([^=;]+)=([^;]*)/.exec(String(raw));
                        if (m)
                            cookies[m[1].trim()] = m[2];
                    }
                    resolve({
                        status: res.statusCode || 0,
                        statusText: res.statusMessage || "",
                        ok: Boolean(res.statusCode && res.statusCode < 400),
                        headers: { get: (name) => { var _a; return (_a = res.headers[String(name).toLowerCase()]) !== null && _a !== void 0 ? _a : null; } },
                        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
                        text: async () => buf.toString("utf8"),
                        rawBody: buf.toString("utf8"),
                    });
                });
            });
            if (currentBody && method !== "GET" && method !== "HEAD")
                req.write(currentBody);
            req.setTimeout(15000, () => req.destroy(new Error("native direct request timeout after 15000ms")));
            req.on("error", (err) => {
                err.details = {
                    message: err.message,
                    code: err.code,
                    errno: err.errno,
                    syscall: err.syscall,
                    address: err.address,
                    family: err.family,
                    cause: err.cause && { message: err.cause.message, code: err.cause.code },
                };
                (0, network_audit_1.recordNetworkAudit)("native-direct-error", {
                    url: targetUrl,
                    method: String((options && options.method) || "GET"),
                    ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
                    ...(0, network_audit_1.auditError)(err),
                    note: "native direct request error",
                });
                reject(err);
            });
            req.end();
        };
        doRequest(targetUrl, 0, undefined, options.method, options.body);
    });
}
/**
 * 带网络层兜底的抓取：WAF 拦完整 Chrome UA 时换极简 UA；
 * 云服务器常见 IPv6 只有 DNS 记录但没有路由，导致默认请求超时，因此强制 IPv4 再试；
 * 直连仍超时时再走公共文本代理，避免服务器出口被目标站丢包时整题失败。
 */
async function fetchPageSmart(url, options) {
    const benchMode = process.env.HARNESS_BENCH_MODE === "1";
    const simpleHeaders = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*" };
    const quick = { timeout: 15000 };
    let currentUrl = url;
    let currentOptions = { ...options, redirect: "manual" };
    const attachFinal = (resp) => {
        if (resp) {
            try {
                resp.finalUrl = currentUrl;
            }
            catch {
                /* ignore */
            }
        }
        return resp;
    };
    // 手动跟随重定向：有些官网（如 https://host/cs）会 301 到 http://host/cs/；
    // 在 Bench 代理下自动跟随到明文 HTTP 会被 Runner 判为不可验证连接，这里统一升级回 HTTPS 并重新选代理。
    const attempt = async (extra) => {
        let resp = null;
        for (let hop = 0; hop <= 5; hop++) {
            const opts = extra ? { ...currentOptions, ...extra } : currentOptions;
            const hasProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
            if (hasProxy)
                opts.agent = (0, proxy_1.proxyAgentForUrl)(currentUrl, "web-fetch-redirect");
            if (benchMode && (await hasInvalidHttpsCertificate(currentUrl))) {
                throw new Error("目标网站 HTTPS 证书与域名不匹配，已跳过该抓取地址");
            }
            resp = await (0, node_fetch_1.default)(currentUrl, opts);
            if (!resp || ![301, 302, 303, 307, 308].includes(resp.status))
                break;
            const location = resp.headers && resp.headers.get ? resp.headers.get("location") : "";
            if (!location || hop === 5)
                break;
            let next;
            try {
                next = new URL(location, currentUrl);
            }
            catch {
                break;
            }
            if (next.protocol === "http:" && currentUrl.startsWith("https://"))
                next.protocol = "https:";
            currentUrl = next.toString();
            currentOptions = { ...currentOptions, agent: (0, proxy_1.proxyAgentForUrl)(currentUrl, "web-fetch-redirect") };
            extra = undefined;
        }
        return attachFinal(resp);
    };
    let res;
    try {
        // 默认强制 IPv4：不少云主机只有 AAAA 记录却没有 IPv6 路由，默认解析会一直挂到超时。
        // 如果目标站确实只支持 IPv6，下面的 catch 分支会再显式试 family:6。
        res = await attempt(options.agent ? undefined : { family: 4 });
    }
    catch (err) {
        // 连接被重置/拒绝/域名不存在时继续换 IPv4、IPv6、原生请求只会重复等待，直接快速失败。
        const fastFailMsg = String((err && err.message) || (err && err.code) || err || "");
        if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|ERR_CONNECTION_RESET/i.test(fastFailMsg))
            throw err;
        if (options.agent) {
            if (!benchMode) {
                // 本地/云主机排障时代理不可用，可退化为直连；Bench 代理是合规边界，不能绕过。
                try {
                    return await attempt({ agent: undefined, headers: simpleHeaders, family: 4, ...quick });
                }
                catch {
                    /* 直连也不通则走原生请求兜底 */
                }
                try {
                    return await nativeFetchDirect(url, { ...options, agent: undefined, headers: simpleHeaders });
                }
                catch {
                    /* 原生请求也不通则走公共代理 */
                }
                const proxied = await fetchViaPublicTextProxy(url);
                if (proxied)
                    return proxied;
            }
            throw err;
        }
        // 先强制 IPv4 + 极简 UA（服务器 IPv6 无路由/被丢包时这是最常见的恢复路径），再试 IPv6
        try {
            return await attempt({ headers: simpleHeaders, family: 4, ...quick });
        }
        catch {
            /* IPv4 也不通继续原生直连兜底 */
        }
        try {
            return await nativeFetchDirect(url, { ...options, headers: simpleHeaders });
        }
        catch {
            /* node-fetch 与原生直连都不通，再试 IPv6 和公共代理 */
        }
        try {
            return await attempt({ headers: simpleHeaders, family: 6, ...quick });
        }
        catch {
            /* IPv6 不可用则走公共代理 */
        }
        const proxied = await fetchViaPublicTextProxy(url);
        if (proxied)
            return proxied;
        throw err;
    }
    if (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        try {
            res = await attempt(options.agent ? undefined : { family: 4 });
        }
        catch {
            /* 落到下方换 UA/IPv4 逻辑 */
        }
    }
    if (!res.ok && (res.status === 403 || res.status === 429 || res.status === 451 || res.status === 503)) {
        // 不少站点的 WAF 会专门拦截伪装成完整 Chrome 的机房请求，换极简 UA 反而能过；
        const trySimple = async (extra) => {
            const eff = extra ? { ...extra } : {};
            try {
                let simple = await attempt({ ...eff, headers: simpleHeaders, ...quick });
                if (simple.ok)
                    return simple;
                if (simple.status === 429 || simple.status === 403) {
                    const html = await simple.text();
                    const continued = await followContinueForm(url, html, options, eff).catch(() => null);
                    if (continued)
                        return continued;
                    simple = new node_fetch_1.Response(html, {
                        status: simple.status,
                        statusText: simple.statusText,
                        headers: simple.headers,
                    });
                }
                return simple;
            }
            catch {
                return null;
            }
        };
        let simple = null;
        if (options.agent) {
            simple = await trySimple();
            if (simple && simple.ok)
                return simple;
            if (!benchMode) {
                const direct = await trySimple({ agent: undefined, family: 4 });
                if (direct && direct.ok)
                    return direct;
                if (direct)
                    simple = direct;
            }
        }
        else {
            // 强制 IPv4 + 极简 UA 优先：很多站点 WAF 拦完整 Chrome UA，且云主机常见 IPv6 黑洞
            const ipv4 = await trySimple({ family: 4 });
            if (ipv4 && ipv4.ok)
                return ipv4;
            const ipv6 = await trySimple({ family: 6 });
            if (ipv6 && ipv6.ok)
                return ipv6;
            if (ipv4)
                simple = ipv4;
            else if (ipv6)
                simple = ipv6;
        }
        // Bench 模式下所有 HTTPS 必须走 Runner 代理并接受其 CA；公共 CORS 代理既不可信也容易超时，
        // 直接跳过，避免把 60 秒预检/180 秒答题时间耗在无关兜底上。
        const proxied = benchMode ? null : await fetchViaPublicTextProxy(url);
        if (proxied)
            return proxied;
        // node-fetch 换 UA 失败时，初始响应可能是原生直连拿到的 429/403 过渡页；
        // 上面的 trySimple 没机会读到它的 HTML，这里必须再对原始响应跑一次继续表单。
        if (!simple) {
            const rawHtml = await res.text().catch(() => "");
            const continued = await followContinueForm(url, rawHtml, options, {}).catch(() => null);
            if (continued)
                return continued;
        }
        if (simple)
            return simple;
    }
    return res;
}
/** HTML 转纯文本：去掉脚本、样式、标签，压缩空白 */
/**
 * 按响应头/网页 meta 里声明的字符集解码。
 * 很多国内站点（证券之星、部分港媒）只把 charset 写在 <meta> 里、响应头不带，
 * node-fetch 的 res.text() 一律按 UTF-8 解，整页就成乱码——直接导致丢分。
 */
function decodeResponse(buf, contentType) {
    const bytes = new Uint8Array(buf);
    let charset = "";
    const fromHeader = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType || "");
    if (fromHeader)
        charset = fromHeader[1];
    if (!charset) {
        const head = Buffer.from(bytes.slice(0, 2048)).toString("latin1");
        const fromMeta = /<meta[^>]+charset\s*=\s*["']?([^\s;"'/>]+)/i.exec(head);
        if (fromMeta)
            charset = fromMeta[1];
    }
    charset = (charset || "").toLowerCase().trim();
    if (!charset || charset === "utf-8" || charset === "utf8") {
        return Buffer.from(bytes).toString("utf8");
    }
    if (charset === "gb2312" || charset === "gbk" || charset === "x-gbk")
        charset = "gbk";
    if (charset === "gb18030")
        charset = "gb18030";
    try {
        // Node 22 自带完整 ICU，GBK / GB18030 都能解
        const decoder = new TextDecoder(charset);
        return decoder.decode(bytes);
    }
    catch {
        return Buffer.from(bytes).toString("utf8");
    }
}
function htmlToText(html) {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        // 表格按“列 | 列”和换行输出，避免扁平化后把 Truss 与 Layout 等相邻列看混
        .replace(/<\/t[dh]\s*>/gi, " | ")
        .replace(/<\/tr\s*>/gi, " __ROW_BREAK__ ")
        .replace(/<br\s*\/?>/gi, " __LINE_BREAK__ ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;|&thinsp;/gi, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .replace(/\s*__ROW_BREAK__\s*/g, "\n")
        .replace(/\s*__LINE_BREAK__\s*/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
/** 解码常见 HTML 实体，避免链接和标题里出现 &amp; 之类的原始字符 */
function decodeHtmlEntities(input) {
    return String(input || "")
        .replace(/&nbsp;|&thinsp;/gi, " ")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .trim();
}
/** 清理链接锚文本或图片 alt 文本 */
function cleanInlineText(input) {
    return decodeHtmlEntities(input.replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}
function decodeJsonStringLiteral(value) {
    return String(value || "")
        .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\(["\\/bfnrt])/g, (_m, ch) => {
        const escapes = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        return escapes[ch] || ch;
    });
}
/** 把内嵌列表里的播放量文本转成可比较的数值；无法解析时排到最后。 */
function parseEmbeddedViewCount(text) {
    const match = /([\d.,]+)\s*(K|M|B|k|m|b|万|亿|億)?/.exec(String(text || "").replace(/,/g, ""));
    if (!match)
        return Number.NEGATIVE_INFINITY;
    let value = parseFloat(match[1]);
    if (!Number.isFinite(value))
        return Number.NEGATIVE_INFINITY;
    const unit = (match[2] || "").toLowerCase();
    if (unit === "k")
        value *= 1000;
    else if (unit === "m")
        value *= 1000000;
    else if (unit === "b")
        value *= 1000000000;
    else if (unit === "万")
        value *= 10000;
    else if (unit === "亿" || unit === "億")
        value *= 100000000;
    return value;
}
/**
 * 部分视频/频道页的列表由内嵌 JSON 提供，普通 HTML 正文会把整段 script 剥掉。
 * 这里只提取当前官方页面已经下发的标题、播放量、发布时间和站内视频链接，不调用外部接口。
 */
function extractEmbeddedMediaEvidence(html, baseUrl) {
    var _a, _b, _c, _d, _e, _f, _g;
    const blocks = [];
    const scriptRe = /<script[^>]*>([\s\S]*?)<\/script>/gi;
    let scriptMatch;
    while ((scriptMatch = scriptRe.exec(html))) {
        const script = scriptMatch[1] || "";
        let pos = 0;
        while (pos < script.length) {
            const idx = script.indexOf('"videoRenderer"', pos);
            if (idx < 0)
                break;
            blocks.push(script.slice(idx, Math.min(script.length, idx + 5000)));
            pos = idx + 15;
        }
    }
    const entries = [];
    const seen = new Set();
    for (const block of blocks) {
        const videoId = ((_a = /"videoId"\s*:\s*"([^"]+)"/.exec(block)) === null || _a === void 0 ? void 0 : _a[1]) || "";
        const title = ((_b = /"title"\s*:\s*\{\s*"runs"\s*:\s*\[\{\s*"text"\s*:\s*"([^"]+)"/.exec(block)) === null || _b === void 0 ? void 0 : _b[1]) ||
            ((_c = /"title"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]+)"/.exec(block)) === null || _c === void 0 ? void 0 : _c[1]) ||
            "";
        const views = ((_d = /"viewCountText"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]+)"/.exec(block)) === null || _d === void 0 ? void 0 : _d[1]) ||
            ((_e = /"viewCountText"\s*:\s*\{\s*"accessibility"\s*:\s*\{\s*"accessibilityData"\s*:\s*\{\s*"label"\s*:\s*"([^"]+)"/.exec(block)) === null || _e === void 0 ? void 0 : _e[1]) ||
            "";
        const published = ((_f = /"publishedTimeText"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]+)"/.exec(block)) === null || _f === void 0 ? void 0 : _f[1]) || "";
        const description = ((_g = /"descriptionSnippet"\s*:\s*\{\s*"runs"\s*:\s*\[\{\s*"text"\s*:\s*"([^"]+)"/.exec(block)) === null || _g === void 0 ? void 0 : _g[1]) || "";
        const cleanTitle = decodeHtmlEntities(decodeJsonStringLiteral(title));
        const cleanViews = decodeHtmlEntities(decodeJsonStringLiteral(views));
        const cleanPublished = decodeHtmlEntities(decodeJsonStringLiteral(published));
        const cleanDescription = decodeHtmlEntities(decodeJsonStringLiteral(description)).slice(0, 180);
        const key = videoId || cleanTitle;
        if (!key || seen.has(key) || (!cleanTitle && !cleanViews))
            continue;
        seen.add(key);
        let link = "";
        if (videoId) {
            try {
                link = new URL("/watch?v=" + encodeURIComponent(videoId), baseUrl).toString();
            }
            catch {
                link = "";
            }
        }
        const parts = [
            cleanTitle,
            cleanViews ? "播放量：" + cleanViews : "",
            cleanPublished ? "发布时间：" + cleanPublished : "",
            cleanDescription ? "简介：" + cleanDescription : "",
            link,
        ].filter(Boolean);
        entries.push({ line: "- " + parts.join("｜"), views: parseEmbeddedViewCount(cleanViews) });
    }
    entries.sort((a, b) => b.views - a.views);
    const lines = entries.slice(0, 20).map((entry) => entry.line);
    return lines.length > 0 ? "【页面脚本内嵌视频列表（按页面下发播放量降序）】\n" + lines.join("\n") : "";
}
/** 过滤明显不是网页链接的 href，例如脚本字符串、JSON 片段、javascript/mailto */
function isValidHref(raw) {
    const value = String(raw || "").trim();
    if (!value || /[\s{}<>]/.test(value))
        return false;
    if (value.indexOf("：") !== -1)
        return false;
    if (/^https?:\/\//i.test(value))
        return true;
    if (value.charAt(0) === "/" || value.charAt(0) === "?" || value.charAt(0) === "#")
        return true;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value))
        return false;
    return true;
}
/** 把相对地址补成绝对地址，并过滤 javascript/mailto/data 等非网页资源 */
function normalizeUrl(raw, baseUrl) {
    const value = decodeHtmlEntities(raw);
    if (!isValidHref(value))
        return null;
    try {
        const url = new URL(value, baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:")
            return null;
        // Runner 的代理检查只覆盖 HTTPS CONNECT；从 https 页面里解析出的 http 链接
        // 一律升级为 https（包括被镜像站改成外部域名的旧链接），避免未走 TLS 的连接被判定为不合规。
        if (url.protocol === "http:" && baseUrl.startsWith("https://")) {
            url.protocol = "https:";
        }
        if (url.href.length > 500)
            return null;
        url.hash = "";
        return url.toString();
    }
    catch {
        return null;
    }
}
/** 常见导航类锚文本，点进去通常是首页/分类页而不是正文 */
const NAV_TEXT_RE = /^(首页|主页|分类|全部|下载|下载安装|登录|登录注册|注册|社区|榜单|排行榜|更多|返回|关于|关于我们|联系我们|帮助|客服|搜索|APP下载|立即下载|播放正片|上一页|下一页|上一篇|下一篇)$/;
/** 站点导航类路径前缀：分类、榜单、社区、下载、搜索、标签、列表页 */
const NAV_PATH_RE = /^\/(category|rank|community|download|search|tags?|list|index|catalog)(\/|$)/i;
/** 判断这个链接是否只是站点导航，过滤掉可以显著减少无效点击 */
function isNavLink(text, url) {
    const label = text.trim();
    // 1. 锚文本本身就是导航词（首页 / 分类 / 登录 / 下载 …）直接丢
    if (label && NAV_TEXT_RE.test(label) && label !== "播放正片")
        return true;
    try {
        const u = new URL(url);
        const p = (u.pathname || "").toLowerCase();
        // 2. 站点首页
        if (p === "/" || p === "")
            return true;
        // 3. 分类页 / 榜单页 / 社区 / 下载 / 搜索页：这些不是内容正文
        if (NAV_PATH_RE.test(p))
            return true;
        return false;
    }
    catch {
        return true;
    }
}
/** 给链接算一个"内容主键"：同一部剧/同一篇文章的不同入口归为一组 */
function contentKey(url) {
    try {
        const u = new URL(url);
        const seriesId = u.searchParams.get("series_id") || u.searchParams.get("id") || u.searchParams.get("aid");
        if (seriesId)
            return "id:" + seriesId;
        const playerMatch = /\/player\/(\d+)/.exec(u.pathname);
        if (playerMatch)
            return "id:" + playerMatch[1];
        const detailMatch = /\/detail\/(\d+)/.exec(u.pathname);
        if (detailMatch)
            return "id:" + detailMatch[1];
        return u.origin + u.pathname;
    }
    catch {
        return url;
    }
}
/** 是不是详情页（详情页比播放页更有信息量） */
function isDetailUrl(url) {
    return /\/(detail|article|news|post|story|wiki)\b/i.test(url) || /series_id=|\/p\/|\/a\//i.test(url);
}
/** 同一内容只保留一条链接，优先保留详情页而不是播放页 */
function collapseByContent(links, limit) {
    const map = new Map();
    for (const link of links) {
        const key = contentKey(link.url);
        const existing = map.get(key);
        if (!existing) {
            map.set(key, link);
            continue;
        }
        if (isDetailUrl(link.url) && !isDetailUrl(existing.url)) {
            map.set(key, link);
        }
    }
    return Array.from(map.values()).slice(0, limit);
}
/** 提取页面中的普通超链接 <a href="..."> */
function extractLinks(html, baseUrl, limit) {
    const links = [];
    const seen = new Set();
    const collectLimit = Math.max(limit * 4, 40);
    const anchorRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRe.exec(html)) !== null && links.length < collectLimit) {
        const rawHref = match[1] || match[2] || match[3] || "";
        const url = normalizeUrl(rawHref, baseUrl);
        if (!url || seen.has(url))
            continue;
        const label = cleanInlineText(match[4] || "").slice(0, 80);
        // 站点导航链接直接丢弃，避免用户点进去发现是首页或分类页
        if (isNavLink(label, url))
            continue;
        seen.add(url);
        links.push({ text: label, url });
    }
    return collapseByContent(links, limit);
}
/** 提取页面中的图片地址 <img src="...">，兼容 srcset */
function extractImages(html, baseUrl, limit) {
    const images = [];
    const seen = new Set();
    const imgRe = /<img\b[^>]*>/gi;
    let match;
    while ((match = imgRe.exec(html)) !== null && images.length < limit) {
        const tag = match[0];
        let rawSrc = "";
        const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        if (srcMatch) {
            rawSrc = srcMatch[1] || srcMatch[2] || srcMatch[3] || "";
        }
        else {
            const srcsetMatch = tag.match(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^>]+))/i);
            if (srcsetMatch) {
                const srcset = srcsetMatch[1] || srcsetMatch[2] || srcsetMatch[3] || "";
                rawSrc = srcset.split(",")[0].trim().split(/\s+/)[0] || "";
            }
        }
        const url = normalizeUrl(rawSrc, baseUrl);
        if (!url || seen.has(url))
            continue;
        const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^>]+))/i);
        const alt = cleanInlineText(altMatch ? altMatch[1] || altMatch[2] || altMatch[3] || "" : "").slice(0, 80);
        // logo、二维码、占位图这些不是内容图，过滤掉
        if (/(logo|icon|favicon|qrcode|qr-code|二维码|头像|avatar|placeholder|spacer|blank)/i.test(alt + " " + url))
            continue;
        images.push({ alt, url });
    }
    return images;
}
/** 把提取结果格式化成模型容易阅读的文本 */
function formatExtracted(links, images) {
    const sections = [];
    // 图表/截图往往排在页面较后的位置：先列图片，避免图片清单被前面大量链接和正文截断。
    if (images.length > 0) {
        const body = images
            .map((item, index) => index + 1 + ". " + (item.alt ? item.alt + "：" : "") + item.url)
            .join("\n");
        sections.push("图片地址（最多30条；如题目涉及图表、截图或示意图，请用 read_image 读取对应图片）：\n" + body);
    }
    if (links.length > 0) {
        const body = links
            .map((item, index) => index + 1 + ". " + (item.text ? item.text + "：" : "") + item.url)
            .join("\n");
        sections.push("页面链接：\n" + body);
    }
    return sections.join("\n\n");
}
/** 粗略识别“只有导航/页脚链接、没有实质正文”的官方抓取结果，避免 700 字门槛误收页脚。 */
function looksLikeBoilerplateMarkdown(markdown) {
    const withoutLinks = String(markdown || "").replace(/!?\[[^\]]*\]\([^)]*\)/g, " ");
    const plain = withoutLinks.replace(/[#>*_`|\s-]+/g, " ").trim();
    if (plain.length < 500)
        return true;
    const sentences = plain.split(/[。！？.!?]+/).filter((item) => item.trim().length >= 20);
    return sentences.length < 2 && plain.length < 1000;
}
/** 从 Markdown 正文提取链接/图片，供 DeepSeek 官方抓取路径保留与原 HTML 路径一致的附加信息。 */
function extractMarkdownLinksAndImages(markdown, baseUrl) {
    const links = [];
    const images = [];
    const seenLinks = new Set();
    const seenImages = new Set();
    const linkRe = /(!?)\[([^\]]*)\]\(\s*<?((?:https?:\/\/|\/)[^)\s>]*)>?(?:\s+["'][^"']*["'])?\s*\)/g;
    let match;
    while ((match = linkRe.exec(markdown)) !== null && (links.length < 45 || images.length < 30)) {
        const isImage = match[1] === "!";
        const label = cleanInlineText(match[2] || "").slice(0, 80);
        const url = normalizeUrl(match[3] || "", baseUrl);
        if (!url)
            continue;
        if (isImage) {
            if (images.length >= 30 || seenImages.has(url))
                continue;
            if (/(logo|icon|favicon|qrcode|qr-code|二维码|头像|avatar|placeholder|spacer|blank)/i.test(label + " " + url))
                continue;
            seenImages.add(url);
            images.push({ alt: label, url });
        }
        else {
            if (links.length >= 45 || seenLinks.has(url))
                continue;
            if (isNavLink(label, url))
                continue;
            seenLinks.add(url);
            links.push({ text: label, url });
        }
    }
    return { links: collapseByContent(links, 45), images };
}
/** 提取页面里的 GET 搜索表单，给出可直接拼关键词调用的 URL（很多站点的栏目搜索只有表单没有普通链接） */
function extractSearchForms(html, baseUrl) {
    const out = [];
    const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
    let fm;
    while ((fm = formRe.exec(html)) !== null && out.length < 3) {
        const attrs = fm[1] || "";
        const body = fm[2] || "";
        const methodMatch = /\bmethod\s*=\s*["']?([a-z]+)/i.exec(attrs);
        const method = (methodMatch ? methodMatch[1] : "get").toLowerCase();
        if (method !== "get")
            continue;
        const actionMatch = /\baction\s*=\s*["']([^"']*)["']/i.exec(attrs);
        const action = normalizeUrl((0, html_util_1.decodeEntities)(actionMatch ? actionMatch[1] : ""), baseUrl);
        if (!action)
            continue;
        const inputs = body.match(/<input\b[^>]*>/gi) || [];
        if (inputs.length === 0 || inputs.length > 6)
            continue;
        for (const tag of inputs) {
            const typeMatch = /\btype\s*=\s*["']?([a-z]+)/i.exec(tag);
            const type = (typeMatch ? typeMatch[1] : "text").toLowerCase();
            if (type === "hidden" || type === "submit" || type === "checkbox" || type === "radio")
                continue;
            const nameMatch = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag);
            if (!nameMatch)
                continue;
            const phMatch = /\bplaceholder\s*=\s*["']([^"']*)["']/i.exec(tag);
            const titleMatch = /\btitle\s*=\s*["']([^"']*)["']/i.exec(tag);
            const hint = decodeHtmlEntities((phMatch ? phMatch[1] : "") || "");
            const tip = decodeHtmlEntities((titleMatch ? titleMatch[1] : "") || "");
            const sep = action.indexOf("?") >= 0 ? "&" : "?";
            let line = "页面 GET 搜索表单：" + action + sep + nameMatch[1] + "=关键词";
            if (hint)
                line += "（输入框提示：" + hint.slice(0, 60);
            if (tip)
                line += (hint ? "；说明：" : "（说明：") + tip.slice(0, 120);
            if (hint || tip)
                line += "）";
            out.push(line);
            break;
        }
    }
    return out;
}
/** 识别搜索引擎结果页，返回命中的搜索引擎名，否则返回空字符串 */
function isSearchEngineResultPage(rawUrl) {
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase();
        const path = (u.pathname || "").toLowerCase();
        const query = u.search.toLowerCase();
        const engines = [
            ["bing.com", "必应"],
            ["google.com", "谷歌"],
            ["baidu.com", "百度"],
            ["sogou.com", "搜狗"],
            ["so.com", "360 搜索"],
            ["duckduckgo.com", "DuckDuckGo"],
            ["yahoo.com", "Yahoo"],
        ];
        for (const pair of engines) {
            if (host === pair[0] || host.endsWith("." + pair[0]) || host.indexOf(pair[0]) !== -1) {
                if (path.indexOf("search") !== -1 || query.indexOf("q=") !== -1 || query.indexOf("wd=") !== -1) {
                    return pair[1];
                }
            }
        }
        return "";
    }
    catch {
        return "";
    }
}
/** 平台官方域名放行后，仍要拦截模型按参数拼出来的站内 API、搜索结果页和接口入口。 */
function isSelfBuiltPlatformEntry(rawUrl) {
    try {
        const u = new URL(rawUrl);
        const loc = ((u.pathname || "") + (u.search || "")).toLowerCase();
        return /\/api\/|\/youtubei\/|getindex|containerid|\/search\?|\/results\?|[?&]q=|[?&]query=|\/follower|\/following/.test(loc);
    }
    catch {
        return false;
    }
}
/** 每个域名的连续失败次数：连续 2 次就熔断，防止模型换镜像反复撞墙 */
const hostFailures = new Map();
function noteHost(host, ok, countFailure = true) {
    if (!host)
        return;
    if (ok) {
        hostFailures.set(host, 0);
        return;
    }
    if (countFailure)
        hostFailures.set(host, (hostFailures.get(host) || 0) + 1);
}
/**
 * 把 JSON 接口响应压成紧凑的“字段：值”摘要，避免原始 JSON 在 6000 字符处被截断时，
 * 真正需要的 title/name/doi 还在后面（例如 Crossref 元数据里 abstract 很长）。
 * 只做通用字段提取，不针对任何具体站点或题目。
 */
function summarizeJsonForFetch(raw) {
    const body = String(raw || "").trim();
    if (!body || (body[0] !== "{" && body[0] !== "["))
        return raw;
    let data;
    try {
        data = JSON.parse(body);
    }
    catch {
        return raw;
    }
    const priorityLines = [];
    const otherLines = [];
    const priorityKey = /(^|\.)(title|name|headline|doi|url|link|publisher|container-title|short-container-title|published|published-print|published-online|author|authors|abstract|description|subtitle|subject|volume|issue|page|type|status|message-type|message-version|total-results|given|family)$/i;
    let count = 0;
    const addLine = (key, val) => {
        if (count >= 140)
            return;
        const s = String(val).replace(/\s+/g, " ").trim();
        if (!s)
            return;
        const clipped = s.length > 450 ? s.slice(0, 450) + "…" : s;
        const line = key + ": " + clipped;
        if (priorityKey.test(key))
            priorityLines.push(line);
        else
            otherLines.push(line);
        count++;
    };
    const walk = (v, path, depth) => {
        if (count >= 140 || depth > 8 || v === null || v === undefined)
            return;
        if (Array.isArray(v)) {
            for (const item of v.slice(0, 10))
                walk(item, path, depth + 1);
            return;
        }
        if (typeof v === "object") {
            for (const [k, val] of Object.entries(v)) {
                const next = path ? path + "." + k : k;
                if (val && typeof val === "object")
                    walk(val, next, depth + 1);
                else
                    addLine(next, val);
            }
            return;
        }
        addLine(path, v);
    };
    walk(data, "", 0);
    const lines = priorityLines.concat(otherLines);
    if (lines.length === 0)
        return raw;
    const text = "【JSON 结构化摘要】\n" + lines.join("\n");
    return text.length > 6000 ? text.slice(0, 6000) + "\n...(JSON 摘要过长已截断)" : text;
}
/** 按关键词截取长文本，返回适合模型阅读的窗口。
 * 多词关键词优先按整段短语定位（例如 "broad filter"），找不到再退化为单词匹配；
 * 否则短词（broad）会命中文章开头的 "More broadly..."，把真正的段落截在窗口外。 */
function clipAroundKeyword(text, keywordRaw, maxLen) {
    if (text.length <= maxLen)
        return text;
    const raw = keywordRaw.replace(/^[“”"']+|[“”"']+$/g, "").trim();
    const terms = raw.split(/\s+/).filter((k) => k.length >= 2);
    const lower = text.toLowerCase();
    const candidates = [];
    if (raw.length >= 2)
        candidates.push(raw.toLowerCase());
    for (const term of terms)
        candidates.push(term.toLowerCase());
    for (const cand of candidates) {
        if (!cand)
            continue;
        const idx = lower.indexOf(cand);
        if (idx >= 0) {
            const start = Math.max(0, idx - 800);
            const end = Math.min(text.length, start + maxLen);
            return ((start > 0 ? "...(前文已略过 " + start + " 字符)\n" : "") +
                text.slice(start, end) +
                (end < text.length ? "\n...(后文还有 " + (text.length - end) + " 字符)" : ""));
        }
    }
    return text.slice(0, maxLen) + "\n...(已截断，原文共 " + text.length + " 字符)";
}
/** 按 offset 从完整正文中继续读取；用于长网页/PDF 第一次返回后被截断的场景。 */
function sliceFromOffset(text, offset, maxLen) {
    const total = text.length;
    const start = Math.max(0, Math.floor(offset));
    if (start >= total) {
        return ("(offset=" + start + " 已超过正文总长度 " + total +
            " 字符；请从 0 到 " + Math.max(0, total - maxLen) + " 之间重新取值)");
    }
    const end = Math.min(total, start + maxLen);
    return ("(从第 " + start + " 字符开始继续读取，正文共 " + total + " 字符)\n" +
        text.slice(start, end) +
        (end < total ? "\n...(后文还有 " + (total - end) + " 字符；继续读取请传 offset=" + end + ")" : ""));
}
/**
 * 原站拒绝访问或不可达时的通用备用读取：
 * 1) Wayback Machine 公开存档；2) 公共网页阅读器（把页面转成纯文本）。
 * 不针对任何具体站点，任何被 403/反爬拦住的网页都可以尝试。
 */
async function fetchViaFallback(url, keywordRaw) {
    // Bench 临时代理会把 archive.org / r.jina.ai 的 TLS 校验失败判为整轮不合规并中断跑分，评测模式直接跳过备用通道。
    if (process.env.HARNESS_BENCH_MODE === "1")
        return null;
    // 备用存档/阅读器会走额外外部请求，仅在主站失败时才能使用；公开网页允许尝试。
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    // 1) Wayback Machine
    try {
        const api = "https://archive.org/wayback/available?url=" + encodeURIComponent(url);
        const ar = await (0, node_fetch_1.default)(api, {
            headers: { "User-Agent": ua, Accept: "application/json" },
            agent: (0, proxy_1.proxyAgentForUrl)(api),
            timeout: 8000,
        });
        if (ar.ok) {
            const data = await ar.json();
            const raw = data && data.archived_snapshots && data.archived_snapshots.closest && data.archived_snapshots.closest.url;
            if (raw) {
                const snapUrl = String(raw).replace(/^http:\/\//i, "https://");
                const sr = await (0, node_fetch_1.default)(snapUrl, {
                    headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
                    agent: (0, proxy_1.proxyAgentForUrl)(snapUrl),
                    timeout: 12000,
                });
                if (sr.ok) {
                    const ct = sr.headers.get("content-type") || "";
                    const buf = await sr.arrayBuffer();
                    const body = decodeResponse(buf, ct);
                    const text = /json/i.test(ct) ? body : htmlToText(body);
                    if (text.trim().length > 80) {
                        return { text: clipAroundKeyword(text, keywordRaw, 4000), via: "Wayback Machine 网页存档" };
                    }
                }
            }
        }
    }
    catch {
        /* 存档不可用时继续尝试下一备用通道 */
    }
    // 2) 公共阅读器：返回页面纯文本/Markdown
    try {
        const readerUrl = "https://r.jina.ai/" + url;
        const rr = await (0, node_fetch_1.default)(readerUrl, {
            headers: { "User-Agent": ua, Accept: "text/plain,*/*" },
            agent: (0, proxy_1.proxyAgentForUrl)(readerUrl),
            timeout: 15000,
        });
        if (rr.ok) {
            const raw = await rr.text();
            const text = raw.trim();
            if (text.length > 80 && !/^\s*\{\s*"error"/i.test(text)) {
                return { text: clipAroundKeyword(text, keywordRaw, 4000), via: "公共网页阅读器" };
            }
        }
    }
    catch {
        /* 阅读器不可用时放弃备用通道 */
    }
    return null;
}
/** 从列表页 HTML 中提取“日期 + 标题 + 链接”条目（适配常见的 li / tr 列表结构） */
function extractListEntries(html, baseUrl) {
    const entries = [];
    const seen = new Set();
    const blockRe = /<(?:li|tr)\b[^>]*>([\s\S]*?)<\/(?:li|tr)>/gi;
    let m;
    while ((m = blockRe.exec(html)) !== null) {
        const block = m[1];
        const dm = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(block);
        if (!dm)
            continue;
        const anchor = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
        if (!anchor)
            continue;
        const href = (0, html_util_1.decodeEntities)(anchor[1]);
        const link = normalizeUrl(href, baseUrl);
        if (!link)
            continue;
        const attrTitle = /<a\b[^>]*\btitle\s*=\s*["']([^"']+)["']/i.exec(block);
        const title = cleanInlineText(anchor[2]) || (attrTitle ? (0, html_util_1.decodeEntities)(attrTitle[1]) : "");
        if (!title)
            continue;
        const date = dm[1] + "-" + (dm[2].length === 1 ? "0" + dm[2] : dm[2]) + "-" + (dm[3].length === 1 ? "0" + dm[3] : dm[3]);
        const key = date + "|" + link;
        if (seen.has(key))
            continue;
        seen.add(key);
        entries.push({ date, title, url: link });
    }
    return entries;
}
/** 解析 date_range 参数：支持 2024-08-01~2024-09-30 / 2024-08-01,2024-09-30 / 2024-08-01 至 2024-09-30 */
function parseDateRange(raw) {
    const re = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/g;
    const found = [];
    let m;
    while ((m = re.exec(raw)) !== null) {
        found.push(m[1] + "-" + (m[2].length === 1 ? "0" + m[2] : m[2]) + "-" + (m[3].length === 1 ? "0" + m[3] : m[3]));
        if (found.length >= 2)
            break;
    }
    if (found.length < 2)
        return null;
    return found[0] <= found[1] ? { start: found[0], end: found[1] } : { start: found[1], end: found[0] };
}
/** 根据列表页 URL 推导第 pageNo 页地址（支持 list.htm→listN.htm、?page=N） */
function buildPageUrl(baseUrl, pageNo) {
    if (pageNo <= 1)
        return baseUrl;
    if (/list\d*\.htm/i.test(baseUrl)) {
        return baseUrl.replace(/list\d*\.htm/i, "list" + pageNo + ".htm");
    }
    if (/[?&]page=\d+/i.test(baseUrl)) {
        return baseUrl.replace(/([?&]page=)\d+/i, "$1" + pageNo);
    }
    if (/\/$/.test(baseUrl))
        return baseUrl + "list" + pageNo + ".htm";
    return "";
}
/** 从列表页 HTML 中探测最大页码（listN.htm 或 “共 N 页”） */
function detectMaxPage(html) {
    let max = 1;
    let m;
    const listRe = /list(\d+)\.htm/gi;
    while ((m = listRe.exec(html)) !== null) {
        const n = Number(m[1]);
        if (isFinite(n) && n > max)
            max = n;
    }
    const pageText = /共\s*(\d+)\s*页/.exec(html) || /(\d+)\s*条\s*\/\s*共\s*(\d+)\s*页/.exec(html);
    if (pageText) {
        const n = Number(pageText[pageText.length - 1]);
        if (isFinite(n) && n > max)
            max = n;
    }
    return max;
}
/** 从列表页 HTML 中提取栏目标题（<title>） */
function extractColumnTitle(html) {
    const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    return m ? cleanInlineText(m[1]) : "";
}
/**
 * 首页/频道页上常有很多栏目列表入口（“更多”按钮等），普通链接提取容易漏掉。
 * 这里把这些列表页入口挑出来并探测其真实标题，方便模型直接拿到“栏目名 → list URL”。
 */
async function extractColumnListPages(html, baseUrl) {
    let baseHost = "";
    try {
        baseHost = new URL(baseUrl).hostname.toLowerCase();
    }
    catch {
        return [];
    }
    const priority = [];
    const normal = [];
    const seen = new Set();
    const anchorRe = /<a\b([^>]*)>/gi;
    let m;
    while ((m = anchorRe.exec(html)) !== null) {
        const attrs = m[1];
        const hm = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
        if (!hm)
            continue;
        const link = normalizeUrl((0, html_util_1.decodeEntities)(hm[1]), baseUrl);
        if (!link)
            continue;
        let pathname = "";
        try {
            const parsed = new URL(link);
            // 只在站内探测栏目入口，绝不跟随外链（如社交主页/友情链接）发请求
            if (parsed.hostname.toLowerCase() !== baseHost)
                continue;
            pathname = parsed.pathname;
        }
        catch {
            continue;
        }
        if (!/(\/list\d*\.(htm|html|psp)|\/index\.(htm|html)|\/)$/i.test(pathname))
            continue;
        const key = link.replace(/\/$/, "");
        if (seen.has(key))
            continue;
        seen.add(key);
        if (/more-link|class\s*=\s*["'][^"']*more/i.test(attrs))
            priority.push(link);
        else
            normal.push(link);
        if (priority.length + normal.length >= 260)
            break;
    }
    const candidates = priority.concat(normal).slice(0, 24);
    if (candidates.length < 3)
        return [];
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    const pages = [];
    // Bench 的临时代理对同一站点的高并发 TLS 握手较敏感：逐个探测，避免 4 路并发把合规校验打挂。
    const probeConcurrency = process.env.HARNESS_BENCH_MODE === "1" ? 1 : 4;
    for (let i = 0; i < candidates.length; i += probeConcurrency) {
        const batch = candidates.slice(i, i + probeConcurrency);
        const results = await Promise.all(batch.map(async (link) => {
            try {
                const res = await (0, node_fetch_1.default)(link, {
                    headers: { "User-Agent": ua, Accept: "text/html,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
                    agent: (0, proxy_1.proxyAgentForUrl)(link),
                    timeout: 12000,
                });
                if (!res.ok)
                    return null;
                const title = extractColumnTitle(await res.text());
                return title ? { title, url: link } : null;
            }
            catch {
                return null;
            }
        }));
        for (const r of results) {
            if (r && !pages.some((p) => p.url === r.url))
                pages.push(r);
        }
    }
    return pages;
}
/**
 * 站点改版后同名栏目常有多个入口（新版入口只保留近期记录，旧归档在另一个列表页）。
 * 给定当前栏目页，在站点首页/频道首页里寻找名称相同的其他列表页入口。
 */
async function discoverSameNameColumns(baseUrl, title) {
    if (!title)
        return [];
    let origin = "";
    let siteRoot = "";
    try {
        const u = new URL(baseUrl);
        origin = u.origin;
        const seg = u.pathname.split("/").filter(Boolean)[0];
        siteRoot = origin + "/" + (seg ? seg + "/" : "");
    }
    catch {
        return [];
    }
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    const homeUrls = [siteRoot, origin + "/"].filter((v, i, arr) => v && arr.indexOf(v) === i);
    const found = [];
    const seen = new Set([baseUrl.replace(/\/$/, "")]);
    const listCandidates = [];
    const priorityCandidates = [];
    const candidateSeen = new Set(seen);
    for (const home of homeUrls) {
        try {
            const res = await (0, node_fetch_1.default)(home, {
                headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
                agent: (0, proxy_1.proxyAgentForUrl)(home),
                timeout: 15000,
            });
            if (!res.ok)
                continue;
            const html = await res.text();
            const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;
            let m;
            while ((m = anchorRe.exec(html)) !== null) {
                const link = normalizeUrl((0, html_util_1.decodeEntities)(m[1]), home);
                if (!link)
                    continue;
                let pathname = "";
                try {
                    const parsed = new URL(link);
                    if (parsed.hostname.toLowerCase() !== new URL(home).hostname.toLowerCase())
                        continue;
                    pathname = parsed.pathname;
                }
                catch {
                    continue;
                }
                // 只接受列表页入口，排除具体文章页
                if (!/(\/list\d*\.(htm|html|psp)|\/index\.(htm|html)|\/)$/i.test(pathname))
                    continue;
                const key = link.replace(/\/$/, "");
                if (candidateSeen.has(key))
                    continue;
                candidateSeen.add(key);
                if (/more-link|class\s*=\s*["'][^"']*more/i.test(m[0]))
                    priorityCandidates.push(link);
                else
                    listCandidates.push(link);
                if (listCandidates.length + priorityCandidates.length >= 260)
                    break;
            }
        }
        catch {
            /* 首页不可达则跳过 */
        }
        if (listCandidates.length + priorityCandidates.length >= 260)
            break;
    }
    // “更多/查看更多”这类入口通常就是栏目列表页，优先探测
    const orderedCandidates = priorityCandidates.concat(listCandidates);
    listCandidates.length = 0;
    listCandidates.push(...orderedCandidates);
    // 逐个探测站内列表页的 <title>，找出与当前栏目同名的其他入口（Bench 下严格串行，避免代理并发 TLS 校验失败）
    const discoverConcurrency = process.env.HARNESS_BENCH_MODE === "1" ? 1 : 6;
    for (let i = 0; i < listCandidates.length && found.length < 5; i += discoverConcurrency) {
        const batch = listCandidates.slice(i, i + discoverConcurrency);
        const results = await Promise.all(batch.map(async (link) => {
            try {
                const res = await (0, node_fetch_1.default)(link, {
                    headers: { "User-Agent": ua, Accept: "text/html,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
                    agent: (0, proxy_1.proxyAgentForUrl)(link),
                    timeout: 8000,
                });
                if (!res.ok)
                    return "";
                const pageTitle = extractColumnTitle(await res.text());
                return pageTitle && (pageTitle.indexOf(title) >= 0 || title.indexOf(pageTitle.split(/[-_|–—\s]+/)[0]) >= 0) ? link : "";
            }
            catch {
                return "";
            }
        }));
        for (const hit of results) {
            if (hit && !seen.has(hit.replace(/\/$/, ""))) {
                seen.add(hit.replace(/\/$/, ""));
                found.push(hit);
            }
        }
    }
    return found;
}
/**
 * 通用分页列表抓取：给定列表页和日期区间，自动探测分页规律、二分定位日期所在页，
 * 再并发抓取区间内的页面并统计/列出该日期范围内的条目。
 */
async function crawlListByDateRange(baseUrl, start, end, keywordRaw, allowDiscover = true) {
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    const cache = new Map();
    const loadPage = async (pageNo) => {
        if (cache.has(pageNo))
            return cache.get(pageNo);
        const pageUrl = buildPageUrl(baseUrl, pageNo);
        if (!pageUrl)
            return null;
        try {
            const res = await fetchPageSmart(pageUrl, {
                headers: {
                    "User-Agent": ua,
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
                agent: (0, proxy_1.proxyAgentForUrl)(pageUrl),
                timeout: 15000,
            });
            if (!res.ok)
                return null;
            const html = await res.text();
            const entries = extractListEntries(html, pageUrl);
            const page = { html, entries };
            cache.set(pageNo, page);
            return page;
        }
        catch {
            return null;
        }
    };
    const first = await loadPage(1);
    if (!first || first.entries.length === 0)
        return null;
    const maxPage = Math.max(1, detectMaxPage(first.html));
    const pageMinDate = (page) => {
        const dates = page.entries.map((e) => e.date).sort();
        return dates[0] || "";
    };
    const pageMaxDate = (page) => {
        const dates = page.entries.map((e) => e.date).sort();
        return dates[dates.length - 1] || "";
    };
    // 列表按时间倒序：二分寻找“最旧日期 <= end”的首个页，以及“最旧日期 < start”的首个页
    let lo = 1;
    let hi = maxPage;
    let firstPage = maxPage;
    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const pg = await loadPage(mid);
        if (!pg || pg.entries.length === 0) {
            hi = mid - 1;
            continue;
        }
        if (pageMinDate(pg) <= end) {
            firstPage = mid;
            hi = mid - 1;
        }
        else {
            lo = mid + 1;
        }
    }
    lo = firstPage;
    hi = maxPage;
    let lastPage = maxPage;
    let foundBelow = false;
    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const pg = await loadPage(mid);
        if (!pg || pg.entries.length === 0) {
            hi = mid - 1;
            continue;
        }
        if (pageMinDate(pg) < start) {
            lastPage = mid;
            foundBelow = true;
            hi = mid - 1;
        }
        else {
            lo = mid + 1;
        }
    }
    if (!foundBelow)
        lastPage = maxPage;
    const pagesToFetch = [];
    for (let p = firstPage; p <= Math.min(lastPage, firstPage + 60); p++)
        pagesToFetch.push(p);
    const allEntries = [];
    const seen = new Set();
    const batchSize = process.env.HARNESS_BENCH_MODE === "1" ? 1 : 5;
    for (let i = 0; i < pagesToFetch.length; i += batchSize) {
        const batch = pagesToFetch.slice(i, i + batchSize);
        const pages = await Promise.all(batch.map((p) => loadPage(p)));
        for (const pg of pages) {
            if (!pg)
                continue;
            for (const e of pg.entries) {
                const key = e.date + "|" + e.url;
                if (seen.has(key))
                    continue;
                seen.add(key);
                allEntries.push(e);
            }
        }
    }
    const inRange = allEntries
        .filter((e) => e.date >= start && e.date <= end)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    if (inRange.length > 0) {
        const kw = keywordRaw
            .split(/\s+/)
            .filter((k) => k.length >= 2)
            .map((k) => k.toLowerCase());
        const matched = kw.length > 0 ? inRange.filter((e) => kw.some((k) => (e.title + e.url).toLowerCase().indexOf(k) >= 0)) : [];
        const shown = matched.length > 0 ? matched : inRange;
        // 通用区分“本单位自己发布/转发上级文件”与“转发兄弟单位（标题含 [XX学院/XX部] 方括号来源标注）”。
        // 题目问“某单位发布了多少条”时，通常只算前者，后者是转发其他单位的内容，不算本单位发布。
        // 只把“转发兄弟学院/学部/研究院”算作其他单位；[武装部][教务处][本科生院] 等属学校机关，
        // 转发它们仍是校级文件，算本单位发布。
        const isForwardedFromSibling = (e) => e.title.indexOf("转发") >= 0 && /\[[^\]]*(学院|学部|研究院)\]/.test(e.title);
        const siblingCount = shown.filter(isForwardedFromSibling).length;
        const ownCount = shown.length - siblingCount;
        const lines = shown.slice(0, 80).map((e, i) => i + 1 + ". " + e.date + " [" + (isForwardedFromSibling(e) ? "转发其他单位" : "本单位发布") + "] " + e.title + "  " + e.url);
        const kwNote = kw.length > 0
            ? "（其中标题含关键词「" + keywordRaw + "」的 " + matched.length + " 条）"
            : "";
        // 列表标题常常只写“学术报告/论坛预告/研讨会”，人名/关键内容只出现在正文。
        // 只要还有关键词没有命中任何标题，就对区间内少量条目逐页核对正文（即使另一个关键词已命中标题）。
        const missingKw = kw.filter((k) => !matched.some((e) => (e.title + e.url).toLowerCase().indexOf(k) >= 0));
        let bodyLines = [];
        if (kw.length > 0 && missingKw.length > 0 && inRange.length > 0 && inRange.length <= 30) {
            const candidates = inRange.slice(0, 30);
            const bodyMatches = [];
            const bodyBatch = 5;
            for (let bi = 0; bi < candidates.length; bi += bodyBatch) {
                const chunk = candidates.slice(bi, bi + bodyBatch);
                const found = await Promise.all(chunk.map(async (e) => {
                    try {
                        const res = await fetchPageSmart(e.url, {
                            headers: {
                                "User-Agent": ua,
                                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                            },
                            agent: (0, proxy_1.proxyAgentForUrl)(e.url),
                            timeout: 12000,
                        });
                        if (!res.ok)
                            return null;
                        // 官网详情页可能是 GBK/GB2312，直接用 res.text() 会乱码导致中文关键词永远匹配不到。
                        const html = decodeResponse(await res.arrayBuffer(), String(res.headers.get("content-type") || ""));
                        const text = htmlToText(html);
                        const lower = text.toLowerCase();
                        const hit = missingKw.find((k) => lower.indexOf(k) >= 0);
                        if (!hit)
                            return null;
                        const at = lower.indexOf(hit);
                        const snippet = text.slice(Math.max(0, at - 80), Math.min(text.length, at + 320)).replace(/\s+/g, " ").trim();
                        return { date: e.date, title: e.title, url: e.url, snippet };
                    }
                    catch {
                        return null;
                    }
                }));
                for (const item of found)
                    if (item)
                        bodyMatches.push(item);
            }
            if (bodyMatches.length > 0) {
                bodyLines = bodyMatches
                    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
                    .slice(0, 12)
                    .map((m, i) => i + 1 + ". " + m.date + " " + m.title + "  " + m.url + "\n   正文命中：" + m.snippet);
            }
        }
        const content = "【列表页日期范围抓取】" +
            baseUrl +
            "\n日期区间：" +
            start +
            " ~ " +
            end +
            "；共 " +
            maxPage +
            " 页；已定位并抓取第 " +
            firstPage +
            " - " +
            Math.min(lastPage, firstPage + 60) +
            " 页；该区间内共 " +
            inRange.length +
            " 条" +
            kwNote +
            "\n分类统计：本单位发布/转发上级文件（原创及转发学校层面通知，不含标题标注 [XX学院/XX学部/XX研究院] 的转发）" +
            ownCount +
            " 条；转发其他单位（标题含 [XX学院/XX学部/XX研究院] 等来源标注）" +
            siblingCount +
            " 条。若题目问“某单位发布了多少条通知”，通常指“本单位发布”这一档，不要把转发其他单位的算进去。" +
            "\n" +
            lines.join("\n") +
            (shown.length > 80 ? "\n...(其余 " + (shown.length - 80) + " 条已略)" : "") +
            (bodyLines.length > 0
                ? "\n\n【正文含关键词「" + keywordRaw + "」的条目（标题未含关键词，已逐页核对正文）】\n" + bodyLines.join("\n")
                : "");
        return { content, count: inRange.length };
    }
    const coverageDates = allEntries.map((e) => e.date).sort();
    const earliest = coverageDates[0] || "";
    const latest = coverageDates[coverageDates.length - 1] || "";
    // 区间内 0 条：可能是站点改版后同名栏目有多个入口（当前入口只保留近期记录）。
    // 自动到站点首页找同名栏目入口并重试，避免把“归档缺失”误判成“当时没发布”。
    if (allowDiscover) {
        const title = extractColumnTitle(first.html).split(/[-_|–—\s]+/)[0] || "";
        const candidates = await discoverSameNameColumns(baseUrl, title);
        for (const cand of candidates) {
            try {
                const alt = await crawlListByDateRange(cand, start, end, keywordRaw, false);
                if (alt && alt.count > 0) {
                    return {
                        content: "【同名栏目归档自动发现】当前入口 " +
                            baseUrl +
                            " 在区间内无记录（该入口现有条目日期跨度 " +
                            earliest +
                            " ~ " +
                            latest +
                            "，可能只是新版/近期入口）。已在站内找到同名栏目 " +
                            cand +
                            " 并完成统计：\n" +
                            alt.content,
                        count: alt.count,
                    };
                }
            }
            catch {
                /* 单个候选失败不影响其他候选 */
            }
        }
    }
    const content = "【列表页日期范围抓取】" +
        baseUrl +
        "\n日期区间：" +
        start +
        " ~ " +
        end +
        "；共 " +
        maxPage +
        " 页；该入口现有 " +
        allEntries.length +
        " 条，日期跨度 " +
        earliest +
        " ~ " +
        latest +
        "；该区间内共 0 条" +
        "\n注意：0 条不代表当时没有发布。若指定区间早于该入口最早日期、或该入口总条数很少（可能只是新版入口/未收录历史归档），请先通过 web_search 用 site:域名 + 栏目名 + 年份，或从学院首页查找同名栏目的历史归档入口，交叉核对后再下结论。";
    return { content, count: 0 };
}
/** 知乎个人主页网页常返回 403，但公开 member API / RSS 可读，统一转成文本返回 */
async function fetchZhihuProfileViaApi(rawUrl, keyword = "") {
    var _a, _b;
    let token = "";
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase();
        if (!(host === "zhihu.com" || host.endsWith(".zhihu.com")))
            return null;
        const m = u.pathname.match(/^\/(?:people|org)\/([^/?#]+)/);
        if (!m)
            return null;
        token = decodeURIComponent(m[1]);
        rawUrl = `https://www.zhihu.com/${m[0].split("/")[1]}/${token}`;
    }
    catch {
        return null;
    }
    const lines = [`【知乎个人主页公开接口】${rawUrl}`];
    let memberOk = false;
    try {
        const api = `https://www.zhihu.com/api/v4/members/${encodeURIComponent(token)}?include=headline,description,gender,follower_count,answer_count,voteup_count,articles_count,question_count`;
        const resp = await Promise.race([
            (0, node_fetch_1.default)(api, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
                    Referer: rawUrl,
                },
                agent: (0, proxy_1.proxyAgentForUrl)(api),
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("zhihu api timeout")), 10000)),
        ]);
        if (resp.ok) {
            const data = await resp.json();
            if (data && data.name) {
                memberOk = true;
                lines.push(`用户名：${data.name}`);
                lines.push(`一句话介绍：${data.headline || "（空）"}`);
                lines.push(`个人简介：${data.description || "（空）"}`);
                if (typeof data.follower_count === "number") {
                    const wan = data.follower_count >= 10000 ? `（约 ${(data.follower_count / 10000).toFixed(1).replace(/\.0$/, "")} 万）` : "";
                    lines.push(`关注者（粉丝）数量：${data.follower_count}${wan}`);
                }
                if (typeof data.answer_count === "number")
                    lines.push(`回答数量：${data.answer_count}`);
                if (typeof data.voteup_count === "number")
                    lines.push(`累计获赞（赞同）数量：${data.voteup_count}`);
                if (typeof data.articles_count === "number")
                    lines.push(`文章数量：${data.articles_count}`);
                if (data.ip_info)
                    lines.push(`IP 属地：${data.ip_info}`);
                if ((_a = data.employments) === null || _a === void 0 ? void 0 : _a.length) {
                    lines.push("工作经历：" +
                        data.employments.map((e) => [e.company, e.job].filter(Boolean).join(" ")).filter(Boolean).join("；"));
                }
                if ((_b = data.educations) === null || _b === void 0 ? void 0 : _b.length) {
                    lines.push("教育经历：" +
                        data.educations.map((e) => [e.school, e.major].filter(Boolean).join(" ")).filter(Boolean).join("；"));
                }
            }
        }
    }
    catch {
        /* member API 失败时继续尝试 RSS */
    }
    // 公开 RSS 会返回该账号最近 100 条回答（标题、问题链接、时间、正文摘要），可补足 member API 没有回答列表的问题。
    try {
        const rssUrl = `https://www.zhihu.com/rss/people/${encodeURIComponent(token)}`;
        const resp = await Promise.race([
            (0, node_fetch_1.default)(rssUrl, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                    Referer: "https://www.zhihu.com/",
                },
                agent: (0, proxy_1.proxyAgentForUrl)(rssUrl),
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("zhihu rss timeout")), 12000)),
        ]);
        if (resp.ok) {
            const xml = await resp.text();
            if (/<rss[\s>]/i.test(xml)) {
                const items = [];
                const itemRe = /<item>([\s\S]*?)<\/item>/gi;
                let im;
                while ((im = itemRe.exec(xml)) !== null) {
                    const block = im[1];
                    const pick = (tag) => {
                        const m = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
                        return m ? m[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim() : "";
                    };
                    const title = decodeHtmlEntities(pick("title"));
                    const link = decodeHtmlEntities(pick("link")).replace(/&amp;/g, "&");
                    const date = pick("pubDate");
                    const descHtml = decodeHtmlEntities(pick("description"));
                    const desc = descHtml
                        .replace(/<br\s*\/?>/gi, " ")
                        .replace(/<[^>]+>/g, " ")
                        .replace(/\s+/g, " ")
                        .trim();
                    if (title)
                        items.push({ title, link, date, desc });
                }
                if (items.length > 0) {
                    lines.push(`\n【知乎公开 RSS 回答列表】共 ${items.length} 条（按发布时间倒序，RSS 字段不含点赞数）`);
                    const kws = keyword.split(/\s+/).filter((x) => x.length >= 2);
                    const matched = kws.length
                        ? items.filter((it) => kws.some((k) => (it.title + " " + it.desc).includes(k)))
                        : [];
                    const titleLines = [];
                    let used = 0;
                    for (let i = 0; i < items.length; i++) {
                        const it = items[i];
                        const qid = /question\/(\d+)/.exec(it.link);
                        const shortLink = qid ? "https://www.zhihu.com/question/" + qid[1] : it.link;
                        const line = `${i + 1}. ${it.title}（${it.date.slice(0, 16)}）${shortLink}`;
                        if (used + line.length > 9000) {
                            titleLines.push(`...(其余 ${items.length - i} 条未展开)`);
                            break;
                        }
                        titleLines.push(line);
                        used += line.length + 1;
                    }
                    lines.push(titleLines.join("\n"));
                    const focus = matched.length > 0 ? matched : items.slice(0, 5);
                    if (focus.length > 0) {
                        lines.push("\n回答正文摘要（节选）：");
                        for (const it of focus.slice(0, 8)) {
                            lines.push(`- ${it.title}\n  ${it.desc.slice(0, 500)}`);
                        }
                    }
                }
            }
        }
    }
    catch {
        /* RSS 不可用则仅返回 member 信息 */
    }
    if (!memberOk && lines.length <= 1)
        return null;
    return lines.join("\n");
}
async function fetchHtmlSmart(url, timeout = 12000) {
    try {
        const res = await fetchPageSmart(url, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            },
            agent: (0, proxy_1.proxyAgentForUrl)(url),
            timeout,
        });
        if (!res || !res.ok)
            return null;
        return decodeResponse(await res.arrayBuffer(), String(res.headers.get("content-type") || ""));
    }
    catch {
        return null;
    }
}
function extractLabeledDetailFields(html) {
    const fields = new Map();
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRe.exec(html)) !== null) {
        const cells = [];
        const cellRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
        let cm;
        while ((cm = cellRe.exec(m[1])) !== null) {
            const cell = cleanInlineText(cm[1].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " "));
            if (cell)
                cells.push(cell);
        }
        if (cells.length < 2)
            continue;
        const label = cells[0].replace(/[：:\s]+$/g, "").replace(/\s+/g, "");
        if (label.length > 24)
            continue;
        const value = cells.slice(1).join(" ").replace(/\s+/g, " ").trim();
        if (!value)
            continue;
        if (!fields.has(label))
            fields.set(label, value);
    }
    return fields;
}
function pickDetailField(fields, patterns) {
    for (const [label, value] of fields.entries()) {
        if (patterns.some((re) => re.test(label)))
            return value;
    }
    return "";
}
function escapeMdCell(v, max = 220) {
    const s = (v || "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max) + "…" : s;
}
/**
 * 通用分页名录抓取：适用于“官网上收录的全部单位/名录，每条有详情页”的整理任务。
 * 自动探测分页模板（如 xx-%1.html / listN.htm / ?page=N），抓完所有列表页，
 * 提取详情链接并并发读取详情页里“名称/地址/开放时间”等表格式字段，直接输出完整 Markdown 表。
 */
async function crawlPaginatedDirectory(baseUrl, deadlineMs = Date.now() + 70000) {
    var _a;
    const fetchBounded = async (url, timeout) => {
        try {
            return await (0, deadline_1.within)(() => fetchHtmlSmart(url, timeout), Math.min(timeout, deadlineMs - Date.now()), "分页读取");
        }
        catch {
            return null;
        }
    };
    const firstHtml = await fetchBounded(baseUrl, 12000);
    if (!firstHtml)
        return null;
    const detectedPages = Math.max(1, detectMaxPage(firstHtml));
    const maxPage = Math.min(60, detectedPages);
    let entriesCapped = false;
    const failedPages = [];
    const base = new URL(baseUrl);
    const listDir = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
    // 常见政务站分页脚本：jumpToPage(...,'/path/xxx-%1.html')
    let template = "";
    const tm = /['"]([^'"]*%1[^'"]*\.html?)['"]/i.exec(firstHtml);
    if (tm)
        template = tm[1];
    if (!template) {
        // 从页面中出现的“下一页/第2页”链接反推模板（把页码数字换回 %1）
        const cand = /(?:href|onclick)\s*=\s*["'][^"']*?['"]?([^'"\s]*?(?:-|_|\/)\d+\.html?)/i.exec(firstHtml);
        const pm = /(?:href|onclick)[\s\S]{0,160}?['"]([^'"]*?(?:-\d+|_\d+|\/index_\d+)\.html?)['"]/i.exec(firstHtml);
        const raw = cand ? cand[1] : pm ? pm[1] : "";
        if (raw)
            template = raw.replace(/([_-])(\d+)(\.html?)$/i, (_s, sep, _n, ext) => sep + "%1" + ext);
    }
    // Use the actual site template for numbered entry pages (e.g. catalog-8.html).
    // For an unnumbered provided index page keep that page as #1, since some sites use a distinct first-page URL.
    const templatePage = (n) => template ? normalizeUrl(template.replace(/%1|\{page\}/gi, String(n)), baseUrl) : null;
    const numberedPath = /(?:-|_)\d+\.html?$/i.test(base.pathname);
    const queryPaged = /[?&]page=\d+/i.test(baseUrl);
    const explicitIndexPage = /index[_-]\d+\.html?$/i.test(base.pathname);
    const numberedPage = Number(((_a = /[_-](\d+)\.html?$/i.exec(base.pathname)) === null || _a === void 0 ? void 0 : _a[1]) || 0);
    const pageLinks = new Map();
    const pageAnchor = /<a\b[^>]*href=["']([^"']+)["'][^>]*>\s*(?:第\s*)?(\d{1,3})(?:\s*页)?\s*<\/a>/gi;
    let pageMatch;
    while ((pageMatch = pageAnchor.exec(firstHtml)) !== null) {
        const n = +pageMatch[2], u = normalizeUrl((0, html_util_1.decodeEntities)(pageMatch[1]), baseUrl);
        if (n >= 1 && n <= detectedPages && u) {
            try {
                const parsed = new URL(u);
                if (parsed.host === base.host && parsed.pathname.startsWith(listDir))
                    pageLinks.set(n, u);
            }
            catch { }
        }
    }
    const firstPageUrl = pageLinks.get(1) || (queryPaged ? baseUrl.replace(/([?&]page=)\d+/i, (_all, prefix) => prefix + 1) :
        numberedPath && templatePage(1) ? templatePage(1) :
            explicitIndexPage ? baseUrl.replace(/index[_-]\d+(\.html?)(?=$|\?)/i, "index$1") :
                numberedPath && numberedPage >= 1 && numberedPage <= detectedPages && detectedPages > 1 ? baseUrl.replace(/([_-])\d+(\.html?)(?=$|\?)/i, (_all, sep, ext) => sep + "1" + ext) : baseUrl);
    const pageUrl = (n) => {
        if (n === 1)
            return firstPageUrl;
        if (pageLinks.has(n))
            return pageLinks.get(n);
        if (template)
            return templatePage(n);
        if (queryPaged)
            return baseUrl.replace(/([?&]page=)\d+/i, (_all, prefix) => prefix + n);
        if (numberedPath && detectedPages > 1)
            return baseUrl.replace(/([_-])\d+(\.html?)(?=$|\?)/i, (_all, sep, ext) => sep + n + ext);
        if (/index\.html?$/i.test(base.pathname))
            return baseUrl.replace(/index\.html?$/i, "index_" + n + ".html");
        return null;
    };
    const extractEntries = (html, pageUrlStr) => {
        const out = [];
        const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        let am;
        while ((am = anchorRe.exec(html)) !== null) {
            const hm = /\bhref\s*=\s*["']([^"']+)["']/i.exec(am[1]);
            if (!hm)
                continue;
            const link = normalizeUrl((0, html_util_1.decodeEntities)(hm[1]), pageUrlStr);
            if (!link)
                continue;
            let parsed;
            try {
                parsed = new URL(link);
            }
            catch {
                continue;
            }
            if (parsed.host !== base.host || !parsed.pathname.startsWith(listDir))
                continue;
            const rest = parsed.pathname.slice(listDir.length);
            // 详情页比列表目录多一层（如 546445/index.html）；排除翻页、导航与锚点
            if (!rest || !rest.includes("/") || /^(index|default|list)[_\-\d]*\.html?$/i.test(rest))
                continue;
            if (/\.(jpg|jpeg|png|gif|pdf|doc|docx|xls|xlsx|zip)(\?|$)/i.test(parsed.pathname))
                continue;
            const title = cleanInlineText(am[2]);
            if (title.length < 2 || title.length > 100)
                continue;
            if (/^(首页|下一页|上一页|更多|返回|详情|登录|注册|网站地图|无障碍)$/.test(title))
                continue;
            out.push({ title: title.replace(/^\d+[.、\s]+/, ""), url: link });
        }
        return out;
    };
    const allEntries = [];
    const seen = new Set();
    const addEntries = (html, u) => {
        for (const e of extractEntries(html, u)) {
            if (seen.has(e.url))
                continue;
            seen.add(e.url);
            if (allEntries.length < 500)
                allEntries.push(e);
            else
                entriesCapped = true;
        }
    };
    // 不管传入的是第几页，都从第 1 页抓到最后 1 页（轻量并发，避免串行耗时）
    const pageHtmlCache = new Map();
    // The entry page is already fetched, regardless of its page number.
    pageHtmlCache.set(baseUrl, firstHtml);
    if (baseUrl !== firstPageUrl)
        pageHtmlCache.set(firstPageUrl, await fetchBounded(firstPageUrl, 10000));
    const pageNums = [];
    for (let p = 1; p <= maxPage; p++)
        pageNums.push(p);
    for (let i = 0; i < pageNums.length; i += 4) {
        const chunk = pageNums.slice(i, i + 4);
        const pages = await Promise.all(chunk.map(async (p) => {
            const u = pageUrl(p);
            if (!u)
                return null;
            if (!pageHtmlCache.has(u))
                pageHtmlCache.set(u, await fetchBounded(u, 10000));
            const html = pageHtmlCache.get(u);
            return html ? { html, u } : null;
        }));
        pages.forEach((pg, j) => {
            if (!pg) {
                failedPages.push(chunk[j]);
                return;
            }
            const before = allEntries.length;
            addEntries(pg.html, pg.u);
            if (allEntries.length === before && !entriesCapped)
                failedPages.push(chunk[j]);
        });
    }
    if (allEntries.length === 0)
        return null;
    // 并发抓取全部详情页
    const detailCache = new Map();
    let cursor = 0;
    const workerCount = Math.min(10, allEntries.length);
    const runWorker = async () => {
        while (cursor < allEntries.length && Date.now() < deadlineMs) {
            const idx = cursor++;
            const e = allEntries[idx];
            if (!detailCache.has(e.url))
                detailCache.set(e.url, await fetchBounded(e.url, 7000));
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    const rows = [];
    const failedDetails = [];
    for (let i = 0; i < allEntries.length; i++) {
        const e = allEntries[i];
        const html = detailCache.get(e.url) || "";
        if (!html) {
            failedDetails.push(e.title);
            rows.push(`| ${i + 1} | ${escapeMdCell(e.title)} | 未核实 | 详情页抓取失败 | 未核实 |`);
            continue;
        }
        const fields = extractLabeledDetailFields(html);
        if (fields.size === 0 && /请先登录|登录后查看|captcha|验证码|Access Denied|Forbidden/i.test(html)) {
            failedDetails.push(e.title);
            rows.push(`| ${i + 1} | ${escapeMdCell(e.title)} | 未核实 | 详情页访问受限 | 未核实 |`);
            continue;
        }
        const name = pickDetailField(fields, [/^博物馆名称$/, /^纪念馆名称$/, /^单位名称$/, /^名称$/]) || e.title;
        const district = pickDetailField(fields, [/^所在地区$/, /^地区$/, /^行政区划$/]);
        const address = pickDetailField(fields, [/^地址$/, /^通讯地址$/, /^详细地址$/, /地址$/]);
        let hours = pickDetailField(fields, [/^开放时间$/, /^参观时间$/, /^营业时间$/, /^开放时间[（(]/, /开放时间/]);
        if (!hours) {
            // 不少详情页把开放时间写在“博物馆介绍”正文里，而不是单独字段
            const intro = pickDetailField(fields, [/介绍/, /简介/]);
            const hm = /(?:开放时间|开馆时间|参观时间)[^。；\n]{0,12}[：:为]?\s*([^。；\n]{4,110})/.exec(intro) ||
                /((?:每周|周二至周日|周一至周日|每天|全年)[^。；\n]{0,80}(?:开放|闭馆)[^。；\n]{0,40})/.exec(intro);
            if (hm)
                hours = hm[1].trim();
        }
        rows.push(`| ${i + 1} | ${escapeMdCell(name)} | ${escapeMdCell(district || "官网未注明", 30)} | ${escapeMdCell(address || "官网未注明")} | ${escapeMdCell(hours || "官网未注明（以官网/公众号最新公告为准）")} |`);
    }
    const lines = [];
    const complete = failedPages.length === 0 && !entriesCapped && detectedPages <= maxPage && failedDetails.length === 0;
    lines.push(`${complete ? "【自动抓取分页名录完成】" : "【自动抓取分页名录不完整】"}已抓取 ${maxPage - failedPages.length}/${detectedPages} 页，共 ${allEntries.length} 条${entriesCapped ? "（已达条目上限）" : ""}${failedPages.length ? "；未读取页：" + failedPages.join("、") : ""}；其中 ${allEntries.length - failedDetails.length} 条详情页读取成功${failedDetails.length ? `，${failedDetails.length} 条失败（${failedDetails.slice(0, 5).join("、")}）` : ""}。`);
    lines.push(complete ? "以下为完整结构化表格，请直接原样整理进最终答案，不要漏行、不要编造：" : "以下为已获取的结构化表格（不完整，请根据失败页/详情重新核实，不得编造）：");
    lines.push("");
    const museumDirectory = /博物馆|纪念馆|museum/i.test(firstHtml.slice(0, 40000) + baseUrl);
    lines.push(museumDirectory ? "| 序号 | 博物馆名称 | 所在地区 | 地址 | 开放时间 |" : "| 序号 | 名称 | 所在地区 | 地址 | 开放时间 |");
    lines.push("| --- | --- | --- | --- | --- |");
    lines.push(...rows);
    lines.push("");
    lines.push(`（数据来源：${baseUrl}${maxPage > 1 ? " 及已成功读取的分页和各单位详情页" : ""}；详情页未列开放时间的，表内已如实标注“官网未注明（以官网/公众号最新公告为准）”，不可编造具体时间。）`);
    return { content: lines.join("\n"), count: allEntries.length };
}
exports.webFetchTool = {
    name: "web_fetch",
    description: "抓取指定 URL 的网页内容并转换为纯文本，同时提取页面中的普通链接和图片地址，适合读取网页正文、收集页面链接或图片 URL。" +
        "若页面是分页名录（有“共N页/下一页”），且任务需要整理该名录的完整名单与详情，传 all_pages=true 可自动翻完所有分页并抓取每条详情页。",
    parameters: {
        url: "目标网页的完整地址，例如 https://example.com",
        keyword: "可选。你要在这篇文档里找的关键词（如“营收”“日期”）。长文档（财报、公告、PDF）一定要填它，" +
            "工具会围绕该关键词截取上下文，不填则只返回开头部分，关键信息往往在很后面。多个词用空格分隔。",
        date_range: "可选。仅用于分页列表页（通知公告/新闻列表等）：传日期区间，如 2024-08-01~2024-09-30。" +
            "工具会自动探测分页、翻页并筛选该日期区间内的条目，返回条数和条目列表（可按 keyword 进一步过滤标题）。",
        all_pages: "可选布尔值。用于“官网上收录的全部单位/名录，逐一整理地址、开放时间等”的分页名录页：" +
            "传 true 会尽量抓取全部分页及详情，返回含完整性状态的 Markdown 表格。all_pages 不支持 offset/keyword 分段，不要重复同一个目录。普通文章不要传。",
        offset: "可选。正文起始字符位置，默认 0；当上次 web_fetch 返回“已截断/后文还有 N 字符”时，" +
            "用它从上次提示的位置继续读取后续正文，避免只看开头。",
    },
    async run(args) {
        let url = args.url;
        if (!url) {
            return { ok: false, content: "", error: "缺少参数 url" };
        }
        if (!/^https?:\/\//i.test(url)) {
            return { ok: false, content: "", error: "url 必须以 http:// 或 https:// 开头" };
        }
        // Runner 的代理审计只覆盖 HTTPS CONNECT；bench 模式下任何明文 http 抓取都可能被判为不合规连接。
        // 统一先升级到 https，若目标站不支持则由常规失败处理并换来源，绝不发出明文 HTTP 请求。
        if (process.env.HARNESS_BENCH_MODE === "1" && /^http:\/\//i.test(url)) {
            url = url.replace(/^http:\/\//i, "https://");
            args.url = url;
        }
        const allPages = (0, web_fetch_utils_1.isAllPagesRequested)(args.all_pages);
        if (allPages) {
            const dir = await crawlPaginatedDirectory(url, Math.min(Date.now() + 70000, typeof args.__deadlineMs === "number" ? args.__deadlineMs : Infinity));
            if (dir) {
                return { ok: true, content: dir.content };
            }
            return {
                ok: false,
                content: "",
                error: "该 URL 未能识别为可分页名录（未探测到多条详情链接，或分页模板无法推断）。请先用普通 web_fetch 查看页面是否为分页名录，或直接抓取具体分页/详情页。",
            };
        }
        // 微博/抖音对普通 HTTP 客户端会返回访客验证/登录页：用本机无头 Edge 的真实浏览器会话兜底读取公开页面与接口
        try {
            const socialHost = new URL(url).hostname.toLowerCase();
            if (socialHost === "zhihu.com" || socialHost.endsWith(".zhihu.com")) {
                const zhihuText = await fetchZhihuProfileViaApi(url, String(args.keyword || ""));
                if (zhihuText) {
                    return { ok: true, content: zhihuText };
                }
            }
            const socialKey = socialEndpointKey(url);
            if (socialKey && (socialEndpointFailures.get(socialKey) || 0) >= 2) {
                return {
                    ok: false,
                    content: "",
                    error: "该社交站点接口本次会话已连续返回登录壳/空正文，换参数重试也不会拿到内容；请停止抓取这个接口，改用已有搜索结果摘要、图片 OCR 或其他公开来源作答。",
                };
            }
            if (socialHost === "weibo.com" || socialHost === "www.weibo.com" || socialHost === "m.weibo.cn" ||
                socialHost === "weibo.cn" || socialHost === "s.weibo.com") {
                const wbText = await (0, weibo_browser_1.fetchWeiboViaBrowser)(url);
                if (wbText && !isSocialShellText(wbText)) {
                    return { ok: true, content: wbText };
                }
                if (wbText && socialKey) {
                    socialEndpointFailures.set(socialKey, (socialEndpointFailures.get(socialKey) || 0) + 1);
                    if (isSocialShellText(wbText)) {
                        return {
                            ok: false,
                            content: "",
                            error: "该社交页面只返回了访客验证/登录壳或无正文结果，换参数重试也无用；请改用已有搜索结果摘要、图片 OCR 或其他公开来源作答。",
                        };
                    }
                }
            }
            if (socialHost === "douyin.com" || socialHost.endsWith(".douyin.com") ||
                socialHost === "iesdouyin.com" || socialHost.endsWith(".iesdouyin.com")) {
                const dyText = await (0, douyin_browser_1.fetchDouyinViaBrowser)(url);
                if (dyText) {
                    return { ok: true, content: dyText };
                }
            }
            if (socialHost === "youtube.com" || socialHost.endsWith(".youtube.com")) {
                const ytText = await (0, viewstats_1.fetchYouTubeChannelViaViewStats)(url);
                if (ytText) {
                    return { ok: true, content: ytText };
                }
            }
        }
        catch {
            /* 浏览器兜底失败时继续走普通 HTTP 抓取 */
        }
        // 同一域名连续失败 2 次后熔断：换镜像/换代理/换路径都没用，只会白烧步数
        let host = "";
        try {
            host = new URL(url).hostname.toLowerCase();
        }
        catch {
            host = "";
        }
        if (process.env.HARNESS_BENCH_MODE === "1" && !(0, index_1.isBenchUrlAllowed)(url)) {
            return { ok: false, content: "", error: "仅支持抓取 http/https 公开网页。" };
        }
        if (process.env.HARNESS_BENCH_MODE === "1" &&
            /(^|\.)(archive\.org|web\.archive\.org|r\.jina\.ai)$/i.test(host)) {
            return { ok: false, content: "", error: "评测代理环境无法访问网页存档/公共阅读器（TLS 校验受限），请直接访问原站或其他公开来源。" };
        }
        const fetchKey = fetchUrlKey(url);
        if (fetchedUrlKeys.has(fetchKey)) {
            const cached = fetchedPageCache.get(fetchKey);
            if (cached) {
                const keywordRaw = String(args.keyword || "").trim();
                const offsetRaw = Number(args.offset);
                const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
                const maxLen = cached.isPdf ? 9000 : 6000;
                const fullLen = cached.text.length;
                const body = offset > 0
                    ? sliceFromOffset(cached.text, offset, maxLen)
                    : keywordRaw
                        ? clipAroundKeyword(cached.text, keywordRaw, maxLen)
                        : cached.text.slice(0, maxLen) + (fullLen > maxLen ? "\n...(已截断，原文共 " + fullLen + " 字符)" : "");
                const extractedTail = cached.extracted ? "\n\n" + cached.extracted : "";
                return {
                    ok: true,
                    content: "【该 URL 已抓取过：以下直接用缓存的完整正文（原文 " + fullLen + " 字符）按新关键词「" +
                        (keywordRaw || "无") + "」重新定位，无需再次联网】\n" + body + extractedTail,
                };
            }
            // 上次抓取失败或外部超时导致没有缓存：释放占位，允许再试一次（连续失败仍由上层工具失败计数兜底）。
            fetchedUrlKeys.delete(fetchKey);
        }
        fetchedUrlKeys.add(fetchKey);
        if (host) {
            const failed = hostFailures.get(host) || 0;
            // API 端点偶发风控，不能因连续失败就熔断拉黑，否则永远拿不到数
            if (failed >= 2 && !/\/api\//i.test(url)) {
                return {
                    ok: false,
                    content: "",
                    error: "该站点（" + host + "）本次会话已连续失败 " + failed + " 次，继续重试（包括换镜像、换代理、换入口路径）只会浪费时间。" +
                        "请立刻停止访问这个站点，改用已拿到的搜索结果摘要、图片 OCR 或其他公开来源作答，并给出最可信候选答案，不要只写无法确认。",
                };
            }
        }
        // 搜索引擎结果页不是内容页，抓它只会浪费步数
        const searchPage = isSearchEngineResultPage(url);
        if (searchPage) {
            // 模型偶尔仍会误抓搜索结果页。直接提取查询词转成一次 web_search，避免浪费步数。
            let searchQuery = "";
            try {
                const parsed = new URL(url);
                searchQuery = (parsed.searchParams.get("q") ||
                    parsed.searchParams.get("wd") ||
                    parsed.searchParams.get("query") ||
                    "").trim();
            }
            catch {
                /* ignore */
            }
            if (searchQuery) {
                const redirected = await web_search_1.webSearchTool.run({ query: searchQuery, limit: 8 });
                if (redirected.ok) {
                    return {
                        ok: true,
                        content: "已将搜索页链接转为 web_search（" + searchQuery + "）的结果：\n" + redirected.content,
                    };
                }
            }
            return {
                ok: false,
                content: "",
                error: "这是搜索引擎结果页（" + searchPage + "），不是正文页面，抓取没有意义。" +
                    "请改用 web_search 检索，或直接抓取 web_search 返回的具体文章链接。",
            };
        }
        // 分页列表页按日期区间统计：自动探测分页、定位页面并汇总区间内条目
        const dateRangeRaw = String(args.date_range || "").trim();
        const range = dateRangeRaw ? parseDateRange(dateRangeRaw) : null;
        if (range) {
            try {
                const crawled = await crawlListByDateRange(url, range.start, range.end, String(args.keyword || ""));
                if (crawled) {
                    noteHost(host, true);
                    return { ok: true, content: crawled.content };
                }
            }
            catch {
                /* 分页抓取失败时退回普通单页抓取 */
            }
        }
        // 普通网页/新闻/官网先用 DeepSeek 官方阅读接口取正文；正文足够长直接返回，
        // 避免再走本地多重抓取与浏览器兜底；失败或正文过短时继续原有抓取链路。
        if (process.env.DEEPSEEK_API_KEY && !range) {
            try {
                const officialTimeout = Math.min(10000, typeof args.__deadlineMs === "number" ? Math.max(3000, args.__deadlineMs - Date.now() - 2000) : 10000);
                const official = await fetchViaDeepSeekReader(url, officialTimeout);
                if (official && official.content.trim().length >= 700 && !looksLikeBoilerplateMarkdown(official.content)) {
                    const fullText = official.content.replace(/\r\n/g, "\n").trim();
                    noteHost(host, true);
                    const maxLen = 9000;
                    const keywordRaw = String(args.keyword || "").trim();
                    const offsetRaw = Number(args.offset);
                    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
                    let shown;
                    if (offset > 0) {
                        shown = sliceFromOffset(fullText, offset, maxLen);
                    }
                    else if (fullText.length > maxLen && keywordRaw) {
                        shown = clipAroundKeyword(fullText, keywordRaw, maxLen);
                    }
                    else {
                        shown =
                            fullText.slice(0, maxLen) +
                                (fullText.length > maxLen ? "\n...(已截断，原文共 " + fullText.length + " 字符)" : "");
                    }
                    const officialUrl = official.url || url;
                    const md = extractMarkdownLinksAndImages(fullText, officialUrl);
                    for (const link of md.links)
                        (0, index_1.registerBenchAllowedUrl)(link.url);
                    const images = process.env.HARNESS_BENCH_MODE === "1"
                        ? md.images.filter((image) => isSameSiteUrl(image.url, officialUrl))
                        : md.images;
                    const extracted = formatExtracted(md.links, images);
                    fetchedPageCache.set(fetchKey, { text: fullText, extracted: extracted || "", isPdf: false });
                    return {
                        ok: true,
                        content: "【通过 DeepSeek 官方抓取获取正文】\n标题：" +
                            (official.title || "无标题") +
                            "\n链接：" +
                            officialUrl +
                            "\n\n" +
                            shown +
                            (extracted ? "\n\n" + extracted : ""),
                    };
                }
            }
            catch {
                /* 官方抓取失败/超时则继续原有抓取链路 */
            }
        }
        if (await hasInvalidHttpsCertificate(url)) {
            return {
                ok: false,
                content: "",
                error: "目标网站 HTTPS 证书与域名不匹配，直接抓取会被 Runner 的 HTTPS 审计拒绝；本次已跳过，请改用其他来源或基于已有证据作答。",
            };
        }
        try {
            // 用真实浏览器 UA：很多站点（萌娘百科、百度百科等）会 403 掉自定义 UA
            const browserUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
            const fetchOptions = {
                headers: {
                    "User-Agent": browserUA,
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
                agent: (0, proxy_1.proxyAgentForUrl)(url, "web-fetch"),
                timeout: 15000,
            };
            // 403/429/5xx 多为偶发风控或服务端抖动：先重试一次、必要时换 IPv6 再决定是否放弃。
            const res = await fetchPageSmart(url, fetchOptions);
            const status = res.status;
            const effectiveUrl = (res && res.finalUrl) || (res && res.url) || url;
            // body/stream 只能消费一次：先一次性读成 ArrayBuffer 并缓存，下面 statusSnippet 与正文共用同一份，
            // 避免先 text() 再 arrayBuffer() 重复读同一 stream 报 "body used already"（曾导致所有网页抓取失败）。
            let bodyBuffer;
            try {
                bodyBuffer = await res.arrayBuffer();
            }
            catch {
                bodyBuffer = new ArrayBuffer(0);
            }
            const statusBody = Buffer.from(bodyBuffer).toString("utf8");
            const statusSnippet = statusBody
                .replace(/<script[\s\S]*?<\/script>/gi, " ")
                .replace(/<style[\s\S]*?<\/style>/gi, " ")
                .replace(/<[^>]+>/g, " ")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 400);
            const snippetPart = statusSnippet ? " 响应片段：" + statusSnippet : "";
            if (!res.ok) {
                const ct0 = res.headers.get("content-type") || "";
                const isJsonApi = /\/api\//i.test(url) || ct0.indexOf("json") !== -1;
                const looksPdf = /application\/pdf/i.test(ct0) || /\.pdf(\?|#|$)/i.test(url);
                // 普通网页被 403/5xx 拦住时，先尝试存档/阅读器等通用备用通道，而不是直接放弃
                if (!isJsonApi && !looksPdf && status !== 404) {
                    const fb = await fetchViaFallback(url, String(args.keyword || ""));
                    if (fb) {
                        noteHost(host, true);
                        return {
                            ok: true,
                            content: "【原站返回 HTTP " + status + "，以下通过" + fb.via + "获取到的正文】\n" + fb.text,
                        };
                    }
                }
                noteHost(host, false);
                if (status === 403 || status === 401 || status === 429 || status === 503) {
                    // JSON 接口被拦截时，明确告诉模型这是偶发风控、可换参数重试，而不是“接口不可达/需登录”
                    const known = !isJsonApi ? (0, index_1.lookupKnownSearchResult)(url) : undefined;
                    const knownHint = known
                        ? " 你在之前的搜索里已经拿到该页摘要（可直接作为作答依据，不要再重复搜索同一事实）：" +
                            known.title + "：" + String(known.content || "").slice(0, 600)
                        : "";
                    const hint = isJsonApi
                        ? "这是 JSON 接口偶发拦截，并非接口不可达或一定需要登录：请稍后重试，或换一个参数或入口再试，不要据此判定“查不到”。"
                        : "该站点拒绝程序访问（反爬或需登录），且存档/阅读器备用通道也未取到内容。不要在这个站点上反复重试，也不要换镜像硬试——" +
                            "直接改用 web_search 结果里的摘要作答，或换一个能访问的来源。" + knownHint;
                    return {
                        ok: false,
                        content: "",
                        error: "HTTP " + status + " " + res.statusText + "：" + hint + snippetPart,
                    };
                }
                return { ok: false, content: "", error: "HTTP " + status + " " + res.statusText + snippetPart };
            }
            noteHost(host, true);
            const contentType = res.headers.get("content-type") || "";
            const isPdf = /application\/pdf/i.test(contentType) || /\.pdf(\?|#|$)/i.test(url);
            const buffer = bodyBuffer;
            const body = isPdf ? "" : decodeResponse(buffer, contentType);
            let text;
            let extracted = "";
            if (isPdf) {
                // 财报/公告基本是 PDF，必须走文本层解析，否则 htmlToText 只会得到乱码。
                // 解析细节交给 core/pdf/extract：pdf-parse 优先，丢字/抽不全时回退带 CMap 的 pdfjs-dist。
                // keyword 同时作为“抽到没抽到目标内容”的判据，各词之间任意命中一个就算抽对。
                const expectWords = String(args.keyword || "")
                    .split(/\s+/)
                    .filter((item) => item.length >= 2);
                let bytes = new Uint8Array(buffer);
                let pdf = await (0, extract_1.extractPdfText)(bytes, { expect: expectWords });
                // 镜像 PDF 偶发返回损坏/非 PDF 字节；等短暂时间重试一次，避免把瞬时网络问题误判成扫描件。
                if (!pdf.text.trim()) {
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    try {
                        const retryRes = await (0, node_fetch_1.default)(url, fetchOptions);
                        if (retryRes.ok) {
                            const retryBytes = new Uint8Array(await retryRes.arrayBuffer());
                            const retryPdf = await (0, extract_1.extractPdfText)(retryBytes, { expect: expectWords });
                            if (retryPdf.text.length > pdf.text.length) {
                                pdf = retryPdf;
                                bytes = retryBytes;
                            }
                        }
                    }
                    catch {
                        /* 重试仍失败时保留第一次的解析过程说明 */
                    }
                }
                text = pdf.text;
                if (!text.trim()) {
                    const head = Buffer.from(bytes.slice(0, Math.min(16, bytes.length)))
                        .toString("latin1")
                        .replace(/[\r\n]+/g, " ");
                    pdf.notes.push(`下载 ${bytes.length} 字节，Content-Type=${contentType || "未提供"}，文件头=${JSON.stringify(head)}`);
                    return {
                        ok: false,
                        content: "",
                        error: "这个 PDF 没有可提取的文本层（多为扫描图片型 PDF）。请改用 web_search 的摘要，或换一个 HTML 来源。" +
                            (pdf.notes.length > 0 ? "（解析过程：" + pdf.notes.join("；") + "）" : ""),
                    };
                }
            }
            else if (contentType.indexOf("application/json") !== -1 ||
                /^\s*[\[{]/.test(body.slice(0, 120))) {
                text = summarizeJsonForFetch(body);
            }
            else {
                // CSV/TSV 数据文件：按行过滤命中关键词的记录，避免 htmlToText 把整个表压成一整段后围绕关键词截取，
                // 导致模型只看到半行、拿不到完整记录（如某行的 ID 与其他字段）。不针对任何具体站点或题目。
                const isCsvResource = /\.csv(\?|#|$)/i.test(url) || /text\/csv/i.test(contentType);
                const kwForCsv = String(args.keyword || "")
                    .split(/\s+/)
                    .filter((k) => k.length >= 2);
                if (isCsvResource && kwForCsv.length > 0) {
                    const rows = body.split(/\r?\n/);
                    const header = /^[^,;\t]*[,;\t]/.test(rows[0] || "") && !/^\d/.test(rows[0] || "") ? rows[0] : "";
                    const matchedRows = rows.filter((row) => kwForCsv.some((k) => row.toLowerCase().indexOf(k.toLowerCase()) >= 0));
                    const shown = matchedRows.slice(0, 40);
                    text =
                        "【CSV 关键词匹配】共匹配 " + matchedRows.length + " 行，显示前 " + shown.length + " 行：\n" +
                            (header ? header + "\n" : "") +
                            shown.join("\n") +
                            (matchedRows.length > shown.length ? "\n...(其余 " + (matchedRows.length - shown.length) + " 行已略)" : "");
                }
                else {
                    text = htmlToText(body);
                }
                // 链接和图片提取只看可见 HTML，避免把 <script> 里的 JSON/模板字符串误判成链接
                const extractionHtml = body
                    .replace(/<script[\s\S]*?<\/script>/gi, " ")
                    .replace(/<style[\s\S]*?<\/style>/gi, " ")
                    .replace(/<!--[\s\S]*?-->/g, " ");
                const links = extractLinks(extractionHtml, effectiveUrl, 45);
                // 页面正文提取出的链接不是模型猜测的入口；登记其 host，供下一次抓取同一来源引用使用。
                for (const link of links)
                    (0, index_1.registerBenchAllowedUrl)(link.url);
                // Bench 轨迹仍不保留第三方 CDN 签名图片；同站正文图片需要暴露给 read_image 识别图表。
                const allImages = extractImages(extractionHtml, effectiveUrl, 30);
                const images = process.env.HARNESS_BENCH_MODE === "1"
                    ? allImages.filter((image) => isSameSiteUrl(image.url, effectiveUrl))
                    : allImages;
                extracted = formatExtracted(links, images);
                const searchForms = extractSearchForms(extractionHtml, effectiveUrl);
                if (searchForms.length > 0) {
                    extracted += "\n\n" + searchForms.join("\n");
                }
                const embeddedEvidence = extractEmbeddedMediaEvidence(body, effectiveUrl);
                if (embeddedEvidence) {
                    extracted += "\n\n" + embeddedEvidence;
                }
                // 首页/频道首页：额外探测栏目列表页入口及标题（如“本科生通知” -> /cs/22291/list.htm）
                try {
                    const pathname = new URL(effectiveUrl).pathname;
                    if (/(\/|index\.(htm|html))$/i.test(pathname)) {
                        const columnPages = await extractColumnListPages(extractionHtml, effectiveUrl);
                        if (columnPages.length > 0) {
                            extracted +=
                                "\n\n栏目列表页入口（自动探测标题；统计某栏目某时间段条数时可直接对此 URL 用 date_range）：\n" +
                                    columnPages.map((p) => "- " + p.title + "：" + p.url).join("\n");
                        }
                    }
                }
                catch {
                    /* 栏目探测失败不影响正文抓取 */
                }
            }
            // 留一份完整正文给后续“同 URL 换关键词”的请求使用，避免重新联网与只能看开头。
            fetchedPageCache.set(fetchKey, { text, extracted: extracted || "", isPdf });
            // 截断策略：有 keyword 时围绕关键词取窗口，无 keyword 时取开头。
            // 财报/公告/研究报告的关键科目往往在几万字之后，从前截断等于永远拿不到；
            // 同一关键词在标题、摘要和正文里可能重复出现，只取第一次窗口会漏掉后文中的数字结论。
            const maxLen = isPdf ? 9000 : 6000;
            const keywordRaw = String(args.keyword || "").trim();
            const offsetRaw = Number(args.offset);
            const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
            if (offset > 0) {
                text = sliceFromOffset(text, offset, maxLen);
            }
            else if (text.length > maxLen && keywordRaw) {
                const kws = keywordRaw.split(/\s+/).filter((k) => k.length >= 2);
                const lowerText = text.toLowerCase();
                const windows = [];
                for (const kw of kws) {
                    const lowerKw = kw.toLowerCase();
                    let searchFrom = 0;
                    while (searchFrom < text.length) {
                        const idx = lowerText.indexOf(lowerKw, searchFrom);
                        if (idx < 0)
                            break;
                        const nearby = text.slice(Math.max(0, idx - 300), Math.min(text.length, idx + 700));
                        const score = /\d+(?:\.\d+)?\s*(%|percent)|token|比例|占比/i.test(nearby) ? 1 : 0;
                        windows.push({
                            start: Math.max(0, idx - 900),
                            end: Math.min(text.length, idx + 1800),
                            score,
                            index: idx,
                        });
                        searchFrom = idx + Math.max(1, lowerKw.length);
                    }
                }
                windows.sort((a, b) => b.score - a.score || a.index - b.index);
                const selected = [];
                let used = 0;
                for (const w of windows) {
                    if (used >= maxLen)
                        break;
                    const overlap = selected.some((s) => w.start <= s.end && w.end >= s.start);
                    if (overlap)
                        continue;
                    selected.push(w);
                    used += w.end - w.start;
                }
                if (selected.length > 0) {
                    selected.sort((a, b) => a.start - b.start);
                    const parts = selected.map((w) => {
                        const prefix = w.start > 0 ? "...(前文已略过 " + w.start + " 字符)\n" : "";
                        const suffix = w.end < text.length ? "\n...(该段后还有 " + (text.length - w.end) + " 字符)" : "";
                        return prefix + text.slice(w.start, w.end) + suffix;
                    });
                    text = parts.join("\n\n--- 另一处关键词上下文 ---\n\n").slice(0, maxLen);
                }
                else {
                    text =
                        "(未找到关键词「" + kws.join(" / ") + "」，以下为开头部分；可换一个更短的词再试)\n" +
                            text.slice(0, maxLen) +
                            "\n...(已截断，原文共 " + text.length + " 字符)";
                }
            }
            else if (text.length > maxLen) {
                text = text.slice(0, maxLen) + "\n...(已截断，原文共 " + text.length + " 字符)";
            }
            const content = extracted ? text + "\n\n" + extracted : text;
            if (!content || !content.trim()) {
                return {
                    ok: false,
                    content: "",
                    error: "页面返回空正文（可能需要登录或动态渲染）。不要据此认定页面没有该信息，也不要拿第三方摘要冒充该页面的公开标注；请改用其他公开来源，或在答案中注明该页面无法核实。",
                };
            }
            return { ok: true, content };
        }
        catch (err) {
            // 网络层失败（超时、连接被重置等）也尝试存档/阅读器，能读到就直接返回
            const fb = await fetchViaFallback(url, String(args.keyword || ""));
            if (fb) {
                noteHost(host, true);
                return {
                    ok: true,
                    content: "【原站请求失败（" + describeError(err) + "），以下通过" + fb.via + "获取到的正文】\n" + fb.text,
                };
            }
            // 连接重置、超时、DNS/TLS 等瞬时网络问题不进入站点熔断计数；站点风控/4xx/5xx 才计入连续失败。
            noteHost(host, false, false);
            return { ok: false, content: "", error: "请求失败：" + describeError(err) };
        }
    },
};
