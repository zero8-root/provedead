export type PluginModule = {
  name: string;
  run: (payload: string) => string;
};

export async function loadPlugin(pluginName: string): Promise<PluginModule> {
  const mod = (await import(`./${pluginName}-plugin.js`)) as PluginModule;
  return mod;
}
