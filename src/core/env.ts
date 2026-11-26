/**
 * env —— 极简 .env 加载器
 *
 * 不引入 dotenv 依赖：程序启动时读取项目根目录的 .env，
 * 把 KEY=VALUE 写进 process.env。已经在 shell 里 export 过的变量不覆盖。
 */
import fs from "fs";
import path from "path";

let loaded = false;

export function loadEnv(): void {
  if (loaded) return;
  loaded = true;

  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;

  const text = fs.readFileSync(envPath, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;

    const eq = line.indexOf("=");
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}
