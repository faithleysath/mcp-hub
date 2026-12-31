import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { it, expect } from "vitest";
import { wav, encodeWav } from "../../servers/netease-music/audio/pcm";
import { fingerprint } from "../../servers/netease-music/audio/fingerprint";
import { recognize_track } from "../../servers/netease-music/tools/recognize";
import { tools } from "../../servers/netease-music/tools";
import type { NeteaseContext } from "../../servers/netease-music/ports";
import type { Input } from "../../servers/netease-music/protocol/endpoints";

const file_id = "f_123456789abc";
const schema = tools.find((t) => t.name === "recognize_track")!.inputSchemaObj;
const tone = Float32Array.from({ length: 24000 }, (_, i) =>
  i < 8000 ? 0 : 0.6 * Math.sin(i * i * 0.00001),
);
const source = encodeWav(tone);

it("rejects malformed tagged streams within a hard process deadline", async () => {
  const bundle = await build({
    platform: "node",
    bundle: true,
    write: false,
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 const {recognize_track}=require("./servers/netease-music/tools/recognize");
 const assert=require("node:assert/strict");
 const tag="49443304000000000000";
 const badFrame="fff338c4"+"ff".repeat(104);
 const adts="fff16040017ffc00002007".repeat(80);
 (async()=>{
 for(const data of ["494433","49443304000080000000"+adts,"4944330400007f7f7f7f",tag+"abcdef",tag+"fff338c400",tag+"fff16040fffffc",tag+badFrame.repeat(90),tag+"fff308c4"+"00".repeat(104),tag+"ffeb38c4"+"00".repeat(104)]){
 const ctx={signal:new AbortController().signal,readBytes:async()=>({bytes:Buffer.from(data,"hex")})};
 await assert.rejects(recognize_track({file_id:"fixture",duration_sec:2},ctx),{code:"BAD_AUDIO"});
 }
 process.stdout.write("done");
 })();`,
    },
    plugins: [
      {
        name: "node-wasm",
        setup(b) {
          b.onLoad({ filter: /\.wasm$/ }, ({ path }) => ({
            contents:
              'export default new WebAssembly.Module(require("node:fs").readFileSync(' +
              JSON.stringify(path) +
              "))",
          }));
        },
      },
    ],
  });
  expect(
    execFileSync(process.execPath, ["-"], {
      input: bundle.outputFiles[0]!.contents,
      timeout: 3000,
      killSignal: "SIGKILL",
      encoding: "utf8",
    }),
  ).toBe("done");
});
it("recognition rejects inline audio, invalid windows, and truncated or malformed PCM", () => {
  for (const args of [
    { base64: "AQ==" },
    { duration_sec: 5 },
    { offset_sec: -1 },
    { offset_sec: 3601 },
    { duration_sec: 1 },
  ])
    expect(schema.safeParse({ file_id, ...args }).success).toBe(false);
  for (const [at, value] of [
    [4, 0xffffffff],
    [16, 0xffffffff],
    [20, 3],
    [22, 32],
    [32, 3],
    [40, 0xffffffff],
  ] as const) {
    const bad = Buffer.from(source);
    if (at === 20 || at === 22 || at === 32) bad.writeUInt16LE(value, at);
    else bad.writeUInt32LE(value, at);
    expect(() => wav(bad, 0, 2)).toThrow("BAD_AUDIO");
  }
  expect(() => wav(source, 1.1, 2)).toThrow("SHORT_AUDIO");
});
it("fingerprint depends on the selected samples, independently of surrounding audio", () => {
  const clip = wav(source, 1, 2);
  const ref = fingerprint(clip);
  expect(ref).toBe(fingerprint(wav(encodeWav(tone.slice(8000)), 0, 2)));
  expect(ref).not.toBe(fingerprint(wav(source, 0, 2)));
  expect(ref).not.toBe(fingerprint(new Float32Array(16000)));
});
it("WAV defaults to fingerprint and manual lyrics recognition sends only the selected PCM", async () => {
  const requests: Input[] = [];
  const ctx = {
    signal: AbortSignal.timeout(3000),
    readBytes: async () => ({ bytes: source }),
    anon: {
      request: async (endpoint: string, args: Input) => {
        requests.push(args);
        return {
          data: {
            result: endpoint === "fingerprint" ? null : [],
            noMatchReason: 10,
          },
        };
      },
    },
  } as unknown as NeteaseContext;
  const args = { file_id, offset_sec: 1, duration_sec: 2 } as const;
  expect(await recognize_track(args, ctx)).toMatchObject({
    matches: [],
    no_match_reason: 10,
    engine: "fingerprint",
  });
  expect(requests[0]?.rawdata).toBe(fingerprint(wav(source, 1, 2)));
  expect(
    await recognize_track({ ...args, engine: "unifymatch" }, ctx),
  ).toMatchObject({ matches: [], engine: "unifymatch" });
  expect(
    Buffer.from(String(requests[1]?.recordAudio), "base64").equals(
      encodeWav(tone.slice(8000)),
    ),
  ).toBe(true);
  ctx.anon.request = async () => ({
    data: {
      result: [
        {
          song: {
            id: 1,
            name: "sample",
            duration: 3456,
            album: { id: 2, name: "record" },
            artists: [{ id: 3, name: "artist" }],
          },
        },
      ],
    },
  });
  expect(await recognize_track(args, ctx)).toMatchObject({
    matches: [{ album_id: "2", artist_ids: ["3"], duration_ms: 3456 }],
  });
  ctx.anon.request = async () => ({ data: { result: null } });
  await expect(
    recognize_track({ ...args, engine: "unifymatch" }, ctx),
  ).rejects.toThrow();
});
