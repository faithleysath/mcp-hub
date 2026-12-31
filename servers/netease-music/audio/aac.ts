import {
  ADTS,
  MP4,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Output,
  Mp4OutputFormat,
} from "mediabunny";
import { MusicError } from "../errors";
import { Buffer } from "node:buffer";

// Remux complete AAC packets only. Never forward container metadata or other tracks.
export async function clipAac(
  bytes: Uint8Array<ArrayBuffer>,
  offset: number,
  duration: number,
) {
  const input = new Input({
    formats: [MP4, ADTS],
    source: new BufferSource(bytes),
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || (await track.getCodec()) !== "aac")
      throw new MusicError("BAD_AUDIO");
    const decoderConfig = await track.getDecoderConfig();
    if (
      !decoderConfig ||
      decoderConfig.numberOfChannels > 2 ||
      decoderConfig.sampleRate > 96000
    )
      throw new MusicError("BAD_AUDIO");
    const sink = new EncodedPacketSink(track);
    const start =
      (await sink.getPacket(offset)) ?? (await sink.getFirstPacket());
    if (!start || start.timestamp + start.duration < offset - 0.001)
      throw new MusicError("SHORT_AUDIO");
    const target = new BufferTarget(),
      source = new EncodedAudioPacketSource("aac");
    const output = new Output({ format: new Mp4OutputFormat(), target });
    output.addAudioTrack(source);
    await output.start();
    let count = 0,
      size = 0,
      total = 0;
    for await (const packet of sink.packets(start)) {
      if (packet.timestamp >= offset + duration - 0.00001) break;
      size += packet.data.length;
      if (
        ++count > 2000 ||
        size > 1024 * 1024 ||
        packet.duration <= 0 ||
        packet.duration > 0.15 ||
        Math.abs(packet.timestamp - offset - total) > 0.15
      )
        throw new MusicError("BAD_AUDIO");
      await source.add(packet.clone({ timestamp: total }), { decoderConfig });
      total += packet.duration;
    }
    if (start.timestamp + total + 0.001 < offset + duration)
      throw new MusicError("SHORT_AUDIO");
    await output.finalize();
    return Buffer.from(target.buffer!);
  } catch (error) {
    if (error instanceof MusicError) throw error;
    throw new MusicError("BAD_AUDIO");
  } finally {
    input.dispose();
  }
}
