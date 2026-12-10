import { readFileSync } from 'node:fs';

type HandlerConfig = {
  defaultHandler: string;
};

type HandlerModule = {
  handle: (data: Record<string, unknown>) => string;
};

export async function dispatchFromConfig(data: Record<string, unknown>): Promise<string> {
  const configUrl = new URL('../../config/handlers.json', import.meta.url);
  const raw = readFileSync(configUrl, 'utf8');
  const cfg = JSON.parse(raw) as HandlerConfig;
  const mod = (await import(`./${cfg.defaultHandler}.js`)) as HandlerModule;
  return mod.handle(data);
}
