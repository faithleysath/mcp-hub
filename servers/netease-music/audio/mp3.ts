import { mp3Frame } from "./frames";
import module from "minimp3-wasm/dist/decoder.opt.wasm";
import { sample } from "./pcm";
import { MusicError } from "../errors";

type Decoder = {
  memory: WebAssembly.Memory;
  decoder_init(): void;
  decoder_set_mp3_data_size(size: number): void;
  decoder_mp3_data_offset(): number;
  decoder_decode(seconds: number): void;
  decoder_pcm_data_offset(): number;
  decoder_pcm_data_size(): number;
  decode_results_sampling_rate(): number;
  decode_results_num_channels(): number;
};
export function mp3(bytes: Uint8Array, offset: number, duration: number) {
  const { hz, channels, samples } = mp3Frame(bytes, 0);
  const start = Math.round(offset * hz),
    stop = start + duration * hz;
  const decoder = new WebAssembly.Instance(module)
    .exports as unknown as Decoder;
  decoder.decoder_init();
  const pcm = new Int16Array(duration * hz * channels);
  let pos = 0;
  for (let at = 0; at < stop; at += samples) {
    if (pos === bytes.length) throw new MusicError("SHORT_AUDIO");
    const frame = mp3Frame(bytes, pos);
    if (
      frame.hz !== hz ||
      frame.channels !== channels ||
      frame.samples !== samples
    )
      throw new MusicError("BAD_AUDIO");
    // Keep the Layer III reservoir, but never let minimp3's two passes scan across a frame boundary.
    if (at + samples > start - hz / 4) {
      const length = frame.end - pos;
      decoder.decoder_set_mp3_data_size(length);
      new Uint8Array(
        decoder.memory.buffer,
        decoder.decoder_mp3_data_offset(),
        length,
      ).set(bytes.subarray(pos, frame.end));
      const block = new Int16Array(
        decoder.memory.buffer,
        decoder.decoder_pcm_data_offset(),
        samples * channels,
      );
      // The wrapper reports the predicted size even when no samples were written.
      block.fill(32767);
      decoder.decoder_decode(0.1);
      if (
        decoder.decoder_pcm_data_size() !== block.byteLength ||
        decoder.decode_results_sampling_rate() !== hz ||
        decoder.decode_results_num_channels() !== channels
      )
        throw new MusicError("BAD_AUDIO");
      if (at + samples > start) {
        if (block.every((v) => v === 32767)) throw new MusicError("BAD_AUDIO");
        pcm.set(
          block.subarray(
            Math.max(0, start - at) * channels,
            Math.min(samples, stop - at) * channels,
          ),
          Math.max(0, at - start) * channels,
        );
      }
    }
    pos = frame.end;
  }
  return sample(
    hz,
    channels,
    duration * hz,
    0,
    duration,
    (i) => pcm[i]! / 32768,
  );
}
