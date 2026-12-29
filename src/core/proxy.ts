import { HttpsProxyAgent } from "https-proxy-agent";
import { rootCertificates } from "node:tls";
import { getExtraCaCerts } from "./tls/trust";
import { recordNetworkAudit, describeProxyAgent } from "./network-audit";

/**
 * Runner 会通过 HTTP_PROXY / HTTPS_PROXY 注入临时代理。
 * 模型调用、搜索和网页抓取都应复用同一套代理、NO_PROXY 旁路规则和临时 CA，
 * 避免未走代理的直连被 Runner 判定为不合规 HTTPS 流量。
 */
const benchSerialAgents = new Map<string, any>();

/**
 * Bench 模式下 Runner 的临时抓包代理对同一时刻的多条 TLS/CONNECT 隧道处理不稳定：
 * 并发请求（例如 360 + Bing 同时发起）会互相卡住，预检直接判“无法验证 HTTPS 连接”。
 * 因此 bench 模式复用同一个 maxSockets=1 的代理 Agent，让所有出站 HTTPS 自动排队串行。
 */
export function proxyAgentForUrl(targetUrl: string, phase = "proxy-agent"): any {
  const started = Date.now();
  const proxy =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "";
  // 自定义 Agent 传入 ca 后会替换 Node 默认信任根；必须把系统根证书和 Runner 临时 CA 合并，
  // 否则代理访问普通 HTTPS 站点会因为缺公共根证书而失败，再退化成直连。
  const ca = [...rootCertificates, ...getExtraCaCerts()];

  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || "").toLowerCase();
  let host = "";
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }

  const bypassed =
    Boolean(proxy) &&
    (noProxy === "*" ||
      noProxy
        .split(",")
        .map((item) => item.trim())
        .some((entry) => entry && (host === entry || host.endsWith("." + entry))));

  let agent: any = undefined;
  if (proxy && !bypassed) {
    if (process.env.HARNESS_BENCH_MODE === "1") {
      const key = proxy;
      agent = benchSerialAgents.get(key);
      if (!agent) {
        agent = new HttpsProxyAgent(proxy, { ca: ca.length > 0 ? ca : undefined, maxSockets: 1, maxFreeSockets: 1 } as any);
        benchSerialAgents.set(key, agent);
      }
    } else {
      agent = new HttpsProxyAgent(proxy, ca.length > 0 ? { ca } : {});
    }
  }
  recordNetworkAudit(phase, {
    url: targetUrl,
    ...describeProxyAgent(agent),
    proxyBypassed: !agent && Boolean(proxy),
    durationMs: Date.now() - started,
    note: !proxy ? "no proxy env" : bypassed ? "NO_PROXY bypass" : "",
  });
  return agent;
}
