export type Codec = {
  encode: (value: unknown) => string;
  decode: (raw: string) => unknown;
};

const codecs = new Map<string, Codec>();

export function registerCodec(name: string, codec: Codec): void {
  codecs.set(name, codec);
}

export function getRegisteredCodecs(): string[] {
  return Array.from(codecs.keys());
}
