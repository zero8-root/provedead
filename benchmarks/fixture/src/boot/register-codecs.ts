import { registerCodec } from './codec-registry.js';

registerCodec('utf8-json', {
  encode: (value: unknown) => JSON.stringify(value),
  decode: (raw: string) => JSON.parse(raw)
});
