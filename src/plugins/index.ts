import { PluginLoader, PresetPlugin } from "../core/plugin-loader";
import { webSearchPlugin } from "./web-search";
import { webFetchPlugin } from "./web-fetch";
import { imageSearchPlugin } from "./image-search";

/** 全部预设插件（按顺序加载，顺序也决定工具清单展示顺序） */
export const PRESET_PLUGINS: PresetPlugin[] = [webSearchPlugin, webFetchPlugin, imageSearchPlugin];

/** 创建已注册全部预设插件的加载器 */
export function createLoader(): PluginLoader {
  const loader = new PluginLoader();
  loader.registerAll(PRESET_PLUGINS);
  return loader;
}

export { webSearchPlugin, webFetchPlugin, imageSearchPlugin };