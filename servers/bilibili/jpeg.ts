import decode, { init as decoder } from "@jsquash/jpeg/decode.js";
import encode, { init as encoder } from "@jsquash/jpeg/encode.js";
import dec from "@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm";
import enc from "@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm";
import { dimensions, canvas } from "./vision";
let ready: Promise<unknown> | undefined;
export function init() {
  const Module = WebAssembly.Module as unknown as new (
    data: Uint8Array<ArrayBuffer>,
  ) => WebAssembly.Module;
  return (ready ??= Promise.all([
    decoder(new Module(dec)),
    encoder(new Module(enc)),
  ]));
}
export async function unpack(b: Buffer) {
  dimensions(b);
  await init();
  return decode(Uint8Array.from(b).buffer);
}
export async function pack(img: ReturnType<typeof canvas>, quality: number) {
  await init();
  return Buffer.from(await encode(img as any, { quality }));
}
