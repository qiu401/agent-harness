import fs from "fs";
import https from "node:https";

/**
 * Runner 会通过环境变量下发临时证书。Node 默认只稳定读取 NODE_EXTRA_CA_CERTS，
 * 这里把 SSL_CERT_FILE / REQUESTS_CA_BUNDLE / CURL_CA_BUNDLE 中的 PEM 证书
 * 同时追加到 Node 内置信任根、全局 HTTPS Agent 和代理 Agent，避免模型接口和网页
 * 抓取在临时代理后遇到证书校验失败。
 */

let extraCaCerts: string[] = [];

function readCertificates(path: string): string[] {
  try {
    if (!fs.existsSync(path)) return [];
    const pem = fs.readFileSync(path, "utf8");
    return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  } catch {
    return [];
  }
}

function loadRunnerCaBundle(): void {
  const paths = [
    process.env.NODE_EXTRA_CA_CERTS,
    process.env.SSL_CERT_FILE,
    process.env.REQUESTS_CA_BUNDLE,
    process.env.CURL_CA_BUNDLE,
  ]
    .filter((item): item is string => Boolean(item && item.trim()))
    .flatMap((item) => item.split(/[;,\n]/))
    .map((item) => item.trim())
    .filter(Boolean);

  const certificates = Array.from(new Set(paths.flatMap(readCertificates)));
  extraCaCerts = certificates;

  if (certificates.length > 0) {
    try {
      https.globalAgent.options.ca = certificates;
    } catch {
      /* 某些 Node 版本全局 Agent 选项不可写时，证书仍会通过代理 Agent 注入。 */
    }
  }
}

export function getExtraCaCerts(): string[] {
  return extraCaCerts;
}

loadRunnerCaBundle();
