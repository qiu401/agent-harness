"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.describeProxyAgent = exports.auditError = exports.recordNetworkAudit = void 0;
const fs_1 = __importDefault(require("fs"));
const trust_1 = require("./tls/trust");
function envFlags() {
    return {
        httpsProxy: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
        httpProxy: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
        noProxy: Boolean(process.env.NO_PROXY || process.env.no_proxy),
        extraCaCert: Boolean(process.env.NODE_EXTRA_CA_CERTS),
        sslCertFile: Boolean(process.env.SSL_CERT_FILE),
        requestsCaBundle: Boolean(process.env.REQUESTS_CA_BUNDLE),
        curlCaBundle: Boolean(process.env.CURL_CA_BUNDLE),
        extraCaCertCount: (0, trust_1.getExtraCaCerts)().length,
    };
}
function hostOf(rawUrl) {
    try {
        return new URL(rawUrl).hostname.toLowerCase();
    }
    catch {
        return "";
    }
}
function sanitizeUrl(rawUrl) {
    try {
        const url = new URL(rawUrl);
        url.hash = "";
        for (const key of Array.from(url.searchParams.keys())) {
            if (/token|key|secret|password|cookie|auth|apikey/i.test(key)) {
                url.searchParams.set(key, "[REDACTED]");
            }
        }
        return url.toString();
    }
    catch {
        return rawUrl.slice(0, 200);
    }
}
function proxyHost(rawProxy) {
    try {
        const url = new URL(rawProxy);
        return url.protocol + "//" + url.host;
    }
    catch {
        return "";
    }
}
function agentClass(agent) {
    return agent && agent.constructor ? String(agent.constructor.name) : "";
}
function recordNetworkAudit(phase, fields = {}) {
    try {
        const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "";
        const record = {
            at: new Date().toISOString(),
            phase,
            benchMode: process.env.HARNESS_BENCH_MODE === "1",
            url: fields.url ? sanitizeUrl(fields.url) : "",
            host: fields.url ? hostOf(fields.url) : "",
            method: fields.method || "",
            status: typeof fields.status === "number" ? fields.status : 0,
            agentPresent: Boolean(fields.agentPresent),
            agentClass: fields.agentClass || "",
            proxyBypassed: Boolean(fields.proxyBypassed),
            proxyHost: proxy ? proxyHost(proxy) : "",
            ca: envFlags(),
            durationMs: typeof fields.durationMs === "number" ? Math.round(fields.durationMs) : 0,
            error: fields.error ? fields.error.slice(0, 300) : "",
            errorCode: fields.errorCode || "",
            note: fields.note || "",
        };
        const debugPath = (process.env.TEMP || process.env.TMP || ".") + "/hb-network-audit.jsonl";
        fs_1.default.appendFileSync(debugPath, JSON.stringify(record) + "\n", "utf8");
    }
    catch {
        /* 审计日志失败不影响答题 */
    }
}
exports.recordNetworkAudit = recordNetworkAudit;
function auditError(err) {
    return {
        error: String((err && err.message) || err || "").slice(0, 300),
        errorCode: err && err.code ? String(err.code) : "",
    };
}
exports.auditError = auditError;
function describeProxyAgent(agent) {
    return { agentPresent: Boolean(agent), agentClass: agentClass(agent) };
}
exports.describeProxyAgent = describeProxyAgent;
