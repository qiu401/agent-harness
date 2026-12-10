import path from "path";
import { loadEnv } from "../core/env";
import { Session } from "../core/session";
import { PluginLoader } from "../core/plugin-loader";
import { createLoader } from "../plugins";

/**
 * 运行时装配：加载 .env、注册插件、创建会话。
 * 界面层（chat.ts）只消费这里产出的对象，不关心初始化细节。
 */
export interface Runtime {
  loader: PluginLoader;
  session: Session;
  projectRoot: string;
}

export function createRuntime(): Runtime {
  const projectRoot = path.resolve(__dirname, "..", "..");
  loadEnv(path.join(projectRoot, ".env"));

  const loader = createLoader();
  const session = new Session();

  return { loader: loader, session: session, projectRoot: projectRoot };
}
