"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getExtraCaCerts = void 0;
const fs_1 = __importDefault(require("fs"));
const node_https_1 = __importDefault(require("node:https"));
const node_tls_1 = require("node:tls");
/**
 * Runner 会通过环境变量下发临时证书。Node 默认只稳定读取 NODE_EXTRA_CA_CERTS，
 * 这里把 SSL_CERT_FILE / REQUESTS_CA_BUNDLE / CURL_CA_BUNDLE 中的 PEM 证书
 * 同时追加到 Node 内置信任根、全局 HTTPS Agent 和代理 Agent，避免模型接口和网页
 * 抓取在临时代理后遇到证书校验失败。
 */
let extraCaCerts = [];
function readCertificates(path) {
    try {
        if (!fs_1.default.existsSync(path))
            return [];
        const pem = fs_1.default.readFileSync(path, "utf8");
        return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
    }
    catch {
        return [];
    }
}
function loadRunnerCaBundle() {
    const paths = [
        process.env.NODE_EXTRA_CA_CERTS,
        process.env.SSL_CERT_FILE,
        process.env.REQUESTS_CA_BUNDLE,
        process.env.CURL_CA_BUNDLE,
    ]
        .filter((item) => Boolean(item && item.trim()))
        .flatMap((item) => item.split(/[;,\n]/))
        .map((item) => item.trim())
        .filter(Boolean);
    const runnerCertificates = Array.from(new Set(paths.flatMap(readCertificates)));
    const certificates = Array.from(new Set([...node_tls_1.rootCertificates, ...runnerCertificates]));
    extraCaCerts = runnerCertificates;
    try {
        node_https_1.default.globalAgent.options.ca = certificates;
    }
    catch {
        /* 某些 Node 版本全局 Agent 选项不可写时，证书仍会通过代理 Agent 注入。 */
    }
}
function getExtraCaCerts() {
    return extraCaCerts;
}
exports.getExtraCaCerts = getExtraCaCerts;
// Node 26 新增了 http.Agent.hasPendingRead 保护：异步 Agent（如 https-proxy-agent）
// 返回刚建立的 TLSSocket 时，若句柄已有可读数据迹象，会被误判为失效连接并立刻以
// "socket hang up" 销毁，导致经 Runner 临时代理的首个 TLS 握手偶发失败。
// 这里恢复 Node 24 及以前的行为，避免请求在交给 HTTP 客户端前被误杀。
try {
    const internalAgent = require("_http_agent");
    if (internalAgent && typeof internalAgent.hasPendingRead === "function") {
        internalAgent.hasPendingRead = () => false;
    }
}
catch {
    /* 非 Node 26 或内部模块不可用时忽略 */
}
loadRunnerCaBundle();
