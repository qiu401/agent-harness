import fs from "fs";
import tls from "node:tls";

/**
 * Runner 会通过环境变量下发临时证书。Node 默认只稳定读取 NODE_EXTRA_CA_CERTS，
 * 这里把 SSL_CERT_FILE / REQUESTS_CA_BUNDLE / CURL_CA_BUNDLE 中的 PEM 证书
 * 也追加到 Node 内置信任根，避免模型接口和网页抓取在临时代理后遇到证书校验失败。
 */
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

  const roots = tls.rootCertificates as string[];
  for (const path of paths) {
    try {
      if (!fs.existsSync(path)) continue;
      const pem = fs.readFileSync(path, "utf8");
      const certificates =
        pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
      for (const cert of certificates) {
        if (!roots.includes(cert)) roots.push(cert);
      }
      if (!process.env.NODE_EXTRA_CA_CERTS) process.env.NODE_EXTRA_CA_CERTS = path;
    } catch {
      /* 单个临时证书文件不可读时，不影响主流程；Runner 失败信息会在平台留档 */
    }
  }
}

loadRunnerCaBundle();
