import fs from "fs";
import { getExtraCaCerts } from "./tls/trust";

/**
 * 只读网络审计：只记录请求阶段、目标主机、代理/CA 是否可用、响应状态和错误摘要，
 * 不记录题目正文、答案、Cookie、Authorization、代理密码或搜索 Key。
 * 任何写日志失败都不能影响 Agent 的正常答题流程。
 */

interface AuditEnvFlags {
  httpsProxy: boolean;
  httpProxy: boolean;
  noProxy: boolean;
  extraCaCert: boolean;
  sslCertFile: boolean;
  requestsCaBundle: boolean;
  curlCaBundle: boolean;
  extraCaCertCount: number;
}

function envFlags(): AuditEnvFlags {
  return {
    httpsProxy: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
    httpProxy: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
    noProxy: Boolean(process.env.NO_PROXY || process.env.no_proxy),
    extraCaCert: Boolean(process.env.NODE_EXTRA_CA_CERTS),
    sslCertFile: Boolean(process.env.SSL_CERT_FILE),
    requestsCaBundle: Boolean(process.env.REQUESTS_CA_BUNDLE),
    curlCaBundle: Boolean(process.env.CURL_CA_BUNDLE),
    extraCaCertCount: getExtraCaCerts().length,
  };
}

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function sanitizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.hash = "";
    for (const key of Array.from(url.searchParams.keys())) {
      if (/token|key|secret|password|cookie|auth|apikey/i.test(key)) {
        url.searchParams.set(key, "[REDACTED]");
      }
    }
    return url.toString();
  } catch {
    return rawUrl.slice(0, 200);
  }
}

function proxyHost(rawProxy: string): string {
  try {
    const url = new URL(rawProxy);
    return url.protocol + "//" + url.host;
  } catch {
    return "";
  }
}

function agentClass(agent: any): string {
  return agent && agent.constructor ? String(agent.constructor.name) : "";
}

export interface NetworkAuditFields {
  url?: string;
  method?: string;
  status?: number;
  agentPresent?: boolean;
  agentClass?: string;
  proxyBypassed?: boolean;
  durationMs?: number;
  error?: string;
  errorCode?: string;
  note?: string;
}

export function recordNetworkAudit(phase: string, fields: NetworkAuditFields = {}): void {
  try {
    const proxy =
      process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "";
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
    fs.appendFileSync(debugPath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    /* 审计日志失败不影响答题 */
  }
}

export function auditError(err: any): { error: string; errorCode: string } {
  return {
    error: String((err && err.message) || err || "").slice(0, 300),
    errorCode: err && err.code ? String(err.code) : "",
  };
}

export function describeProxyAgent(agent: any): { agentPresent: boolean; agentClass: string } {
  return { agentPresent: Boolean(agent), agentClass: agentClass(agent) };
}
