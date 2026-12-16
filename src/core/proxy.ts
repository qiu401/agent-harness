import { HttpsProxyAgent } from "https-proxy-agent";

/**
 * Runner 会通过 HTTP_PROXY / HTTPS_PROXY 注入临时代理。
 * 模型调用、搜索和网页抓取都应复用同一套代理与 NO_PROXY 旁路规则，
 * 避免未走代理的直连被 Runner 判定为不合规 HTTPS 流量。
 */
export function proxyAgentForUrl(targetUrl: string) {
  const proxy =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "";
  if (!proxy) return undefined;

  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || "").toLowerCase();
  if (noProxy === "*") return undefined;

  let host = "";
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }

  const bypassed = noProxy
    .split(",")
    .map((item) => item.trim())
    .some((entry) => entry && (host === entry || host.endsWith("." + entry)));

  return bypassed ? undefined : new HttpsProxyAgent(proxy);
}
