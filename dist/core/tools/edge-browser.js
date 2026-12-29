"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.edgeEvaluate = exports.edgePageText = exports.edgeFetchMany = exports.edgeFetchText = void 0;
const child_process_1 = require("child_process");
const http_1 = __importDefault(require("http"));
const net_1 = __importDefault(require("net"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
/**
 * 用本机 Windows 的 Edge/Chrome 无头模式跑一段同源 fetch / 渲染页面 / 读取页面上下文。
 * 微博、知乎、抖音等站点会给普通 HTTP 客户端返回访客验证、登录页或空壳 HTML，
 * 真实浏览器可完成访客校验、执行 JS 并渲染出主页公开信息。
 * 这里只使用临时新建的无头 profile，不读取本地用户浏览器目录。
 */
function findBrowser() {
    const candidates = [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
    for (const p of candidates) {
        try {
            if (fs_1.default.existsSync(p))
                return p;
        }
        catch {
            /* ignore */
        }
    }
    return "";
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function appendDiag(line) {
    try {
        fs_1.default.appendFileSync(path_1.default.join(os_1.default.tmpdir(), "hb-edge-diag.log"), new Date().toISOString() + " " + line + "\n");
    }
    catch {
        /* ignore */
    }
}
function getFreePort() {
    return new Promise((resolve) => {
        const srv = net_1.default.createServer();
        srv.once("error", () => resolve(9400 + Math.floor(Math.random() * 400)));
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 9400 + Math.floor(Math.random() * 400);
            srv.close(() => resolve(port));
        });
    });
}
function httpJson(port, urlPath, method = "GET") {
    return new Promise((resolve, reject) => {
        const req = http_1.default.request({ host: "127.0.0.1", port, path: urlPath, method, timeout: 3000 }, (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => {
                try {
                    resolve(JSON.parse(body));
                }
                catch (err) {
                    reject(err);
                }
            });
        });
        req.on("error", reject);
        req.on("timeout", () => {
            req.destroy(new Error("timeout"));
        });
        req.end();
    });
}
async function openEdgePage(bootstrapUrl, timeoutMs = 25000) {
    const wsCtor = global.WebSocket;
    if (!wsCtor)
        return null;
    const browser = findBrowser();
    if (!browser)
        return null;
    const port = await getFreePort();
    const userDir = path_1.default.join(os_1.default.tmpdir(), "hb-edge-" + Date.now() + "-" + Math.floor(Math.random() * 100000));
    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "";
    const edgeArgs = [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--metrics-recording-only",
        "--mute-audio",
        "--ignore-certificate-errors",
        "--allow-running-insecure-content",
        "--window-size=1280,1800",
        "--remote-debugging-port=" + port,
        "--remote-allow-origins=*",
        "--user-data-dir=" + userDir,
        "about:blank",
    ];
    if (proxy) {
        // 评测 Runner 通过 HTTP_PROXY 注入临时代理并检查出站 HTTPS；Edge 不读环境变量，需要显式指定。
        edgeArgs.splice(edgeArgs.length - 1, 0, "--proxy-server=" + proxy.replace(/\/+$/, ""));
    }
    const proc = (0, child_process_1.spawn)(browser, edgeArgs, { stdio: "ignore", windowsHide: true });
    let stderrHint = "";
    proc.on("error", (err) => {
        stderrHint = String(err && err.message ? err.message : err);
        appendDiag("spawn error " + stderrHint);
    });
    const close = () => {
        try {
            if (proc.pid) {
                if (process.platform === "win32") {
                    (0, child_process_1.spawnSync)("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
                }
                else {
                    proc.kill("SIGKILL");
                }
            }
        }
        catch {
            /* ignore */
        }
        try {
            fs_1.default.rmSync(userDir, { recursive: true, force: true });
        }
        catch {
            /* ignore */
        }
    };
    try {
        let ready = false;
        for (let i = 0; i < 45; i++) {
            if (proc.exitCode !== null && proc.exitCode !== 0)
                break;
            try {
                await httpJson(port, "/json/version");
                ready = true;
                break;
            }
            catch {
                await sleep(250);
            }
        }
        if (!ready) {
            appendDiag("not ready browser=" + browser + " port=" + port + " exit=" + proc.exitCode + " " + stderrHint);
            close();
            return null;
        }
        const page = await httpJson(port, "/json/new?about:blank", "PUT");
        if (!page || !page.webSocketDebuggerUrl) {
            appendDiag("no websocket url");
            close();
            return null;
        }
        // Windows 上 localhost 可能先解析到 IPv6 ::1，而 Edge CDP 只监听 127.0.0.1；
        // 统一改写成 IPv4 字面量，避免 Runner 环境下 WebSocket 直接失败。
        const wsUrl = String(page.webSocketDebuggerUrl)
            .replace(/^ws:\/\/localhost:/i, "ws://127.0.0.1:")
            .replace(/^ws:\/\/\[::1\]:/i, "ws://127.0.0.1:");
        let ws = null;
        let seq = 0;
        const pending = new Map();
        const attach = (socket) => {
            socket.onmessage = (ev) => {
                try {
                    const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
                    const msg = JSON.parse(raw);
                    if (msg.id && pending.has(msg.id)) {
                        pending.get(msg.id)(msg);
                        pending.delete(msg.id);
                    }
                }
                catch {
                    /* ignore */
                }
            };
        };
        const connect = async (socket) => {
            attach(socket);
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("ws open timeout")), 8000);
                socket.onopen = () => {
                    clearTimeout(timer);
                    resolve(null);
                };
                socket.onerror = (e) => {
                    var _a, _b;
                    clearTimeout(timer);
                    const detail = e && (e.message || ((_a = e.error) === null || _a === void 0 ? void 0 : _a.message) || e.type) ? (e.message || ((_b = e.error) === null || _b === void 0 ? void 0 : _b.message) || e.type) : String(e);
                    reject(new Error("ws error: " + detail));
                };
            });
        };
        let lastWsErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                ws = new wsCtor(wsUrl);
                await connect(ws);
                lastWsErr = null;
                break;
            }
            catch (e) {
                lastWsErr = e;
                try {
                    ws && ws.close && ws.close();
                }
                catch { /* ignore */ }
                ws = null;
                if (attempt === 0)
                    await sleep(300);
            }
        }
        if (!ws || lastWsErr) {
            appendDiag("ws connect failed url=" + wsUrl + " err=" + String(lastWsErr && (lastWsErr.message || lastWsErr)));
            close();
            return null;
        }
        const send = (method, params = {}) => new Promise((resolve) => {
            const id = ++seq;
            const timer = setTimeout(() => {
                if (pending.has(id)) {
                    pending.delete(id);
                    resolve({ error: { message: "cdp timeout " + method } });
                }
            }, 15000);
            pending.set(id, (msg) => {
                clearTimeout(timer);
                resolve(msg);
            });
            try {
                ws.send(JSON.stringify({ id, method, params }));
            }
            catch (err) {
                clearTimeout(timer);
                pending.delete(id);
                resolve({ error: { message: String(err && err.message ? err.message : err) } });
            }
        });
        await send("Page.enable");
        await send("Network.enable");
        const nav = await send("Page.navigate", { url: bootstrapUrl });
        if (nav && nav.error)
            appendDiag("navigate error " + JSON.stringify(nav.error));
        // 等页面离开 about:blank 或最多 10 秒；具体内容由调用方轮询等待
        const deadline = Date.now() + Math.min(10000, Math.max(2000, timeoutMs));
        while (Date.now() < deadline) {
            await sleep(250);
            const st = await send("Runtime.evaluate", { expression: "location.href + '|' + document.readyState", returnByValue: true });
            const val = st && st.result && st.result.result && st.result.result.value;
            if (typeof val === "string" && !val.startsWith("about:blank") && /\|(interactive|complete)$/.test(val))
                break;
        }
        return {
            send,
            close: () => {
                try {
                    ws.close();
                }
                catch {
                    /* ignore */
                }
                close();
            },
        };
    }
    catch (err) {
        appendDiag("open failed " + String(err && err.message ? err.message : err));
        close();
        return null;
    }
}
async function evalOnPage(page, expression) {
    const res = await page.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });
    if (res && res.result && res.result.exceptionDetails)
        return undefined;
    return res && res.result && res.result.result ? res.result.result.value : undefined;
}
/** 等待页面满足条件：expression 返回真值 */
async function waitForCondition(page, expression, timeoutMs, pollMs = 400) {
    const deadline = Date.now() + timeoutMs;
    do {
        const v = await evalOnPage(page, expression);
        if (v)
            return true;
        await sleep(pollMs);
    } while (Date.now() < deadline);
    return false;
}
/** 在真实浏览器会话中执行 fetch(apiUrl)，返回响应文本；失败返回空串 */
async function edgeFetchText(bootstrapUrl, apiUrl, timeoutMs = 30000) {
    const page = await openEdgePage(bootstrapUrl);
    if (!page)
        return "";
    try {
        // 等页面真正产生会话 cookie（有 body 文本或 cookie 非空）再发同源请求
        await waitForCondition(page, "document.readyState === 'complete' && (document.cookie.length > 0 || (document.body && document.body.innerText.trim().length > 20))", 8000);
        const expr = `(async()=>{try{const r=await fetch(${JSON.stringify(apiUrl)},{credentials:"include",headers:{"X-Requested-With":"XMLHttpRequest","Accept":"application/json, text/plain, */*"}});return await r.text();}catch(e){return "";}})()`;
        const res = await Promise.race([
            page.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }),
            sleep(timeoutMs + 5000).then(() => null),
        ]);
        const value = res && res.result && res.result.result ? res.result.result.value : "";
        return typeof value === "string" ? value : "";
    }
    catch {
        return "";
    }
    finally {
        page.close();
    }
}
exports.edgeFetchText = edgeFetchText;
/** 在同一浏览器会话里依次 fetch 多个同源 URL，保留访客校验 cookie（用于需要翻页的接口） */
async function edgeFetchMany(bootstrapUrl, apiUrls, timeoutMs = 25000) {
    const page = await openEdgePage(bootstrapUrl);
    if (!page)
        return apiUrls.map(() => "");
    const out = [];
    try {
        await waitForCondition(page, "document.readyState === 'complete' && (document.cookie.length > 0 || (document.body && document.body.innerText.trim().length > 20))", 8000);
        for (const apiUrl of apiUrls) {
            const expr = `(async()=>{try{const r=await fetch(${JSON.stringify(apiUrl)},{credentials:"include",headers:{"X-Requested-With":"XMLHttpRequest","Accept":"application/json, text/plain, */*"}});return await r.text();}catch(e){return "";}})()`;
            const res = await Promise.race([
                page.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }),
                sleep(timeoutMs + 5000).then(() => null),
            ]);
            const value = res && res.result && res.result.result ? res.result.result.value : "";
            out.push(typeof value === "string" ? value : "");
        }
        return out;
    }
    catch {
        while (out.length < apiUrls.length)
            out.push("");
        return out;
    }
    finally {
        page.close();
    }
}
exports.edgeFetchMany = edgeFetchMany;
/** 用无头浏览器打开页面并返回可见文本（body.innerText），等待正文稳定 */
async function edgePageText(url, waitMs = 12000) {
    const page = await openEdgePage(url);
    if (!page)
        return "";
    try {
        const deadline = Date.now() + Math.max(waitMs, 3000);
        let last = "";
        let stableCount = 0;
        while (Date.now() < deadline) {
            const txt = await evalOnPage(page, "document.body ? document.body.innerText : ''");
            const cur = typeof txt === "string" ? txt : "";
            if (cur.length > 2 && cur === last) {
                stableCount++;
                if (stableCount >= 2)
                    break;
            }
            else {
                stableCount = 0;
                last = cur;
            }
            await sleep(500);
        }
        if (last.length <= 2) {
            const txt = await evalOnPage(page, "document.body ? document.body.innerText : ''");
            last = typeof txt === "string" ? txt : "";
        }
        if (last.trim().length <= 2)
            appendDiag("empty page text url=" + url);
        return last;
    }
    catch {
        return "";
    }
    finally {
        page.close();
    }
}
exports.edgePageText = edgePageText;
/** 用无头浏览器打开页面、等待条件或固定时间后执行任意 JS 表达式并返回结果 */
async function edgeEvaluate(url, expression, waitMs = 6000, readyExpression) {
    const page = await openEdgePage(url);
    if (!page)
        return undefined;
    try {
        if (readyExpression) {
            await waitForCondition(page, readyExpression, waitMs);
        }
        else {
            await waitForCondition(page, "document.readyState === 'complete'", Math.min(waitMs, 6000));
            await sleep(Math.max(0, waitMs - 2000));
        }
        return await evalOnPage(page, expression);
    }
    catch {
        return undefined;
    }
    finally {
        page.close();
    }
}
exports.edgeEvaluate = edgeEvaluate;
