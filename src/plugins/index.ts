import { PresetPlugin } from "../core/plugin-loader";
import { webSearchPlugin } from "./web-search";
import { webFetchPlugin } from "./web-fetch";

/**
 * 预置插件清单（presets）
 *
 * 对照 dsh 的 preset 管理：所有内置插件在这里集中登记，
 * 插件管理器启动时一次性加载。以后新增工具，只需新建一个插件
 * 文件并追加到这个数组，agent 核心代码不用动。
 */
export const presets: PresetPlugin[] = [webSearchPlugin, webFetchPlugin];
