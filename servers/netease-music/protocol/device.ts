import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
export type Device = { deviceId: string; sDeviceId: string };
const padded = (b: Buffer) =>
  b.toString("base64").replaceAll("+", "-").replaceAll("/", "_");
export function guestName(id: string) {
  const mask = Buffer.from("3go8&$8*3*3h0k(2)2");
  const data = Buffer.from(id).map(
    (x: number, i: number) => x ^ mask.readUInt8(i % mask.length),
  );
  return padded(
    Buffer.from(id + " " + padded(createHash("md5").update(data).digest())),
  );
}
export function profile(device: Device, android: boolean) {
  return {
    ...device,
    os: android ? "android" : "pc",
    osver: android ? "14" : "10.0.19045",
    appver: android ? "9.5.61" : "3.1.29.205117",
    channel: "netease",
    versioncode: "140",
    buildver: String(Math.floor(Date.now() / 1000)),
    resolution: "1920x1080",
    requestId:
      Date.now() +
      "_" +
      String(crypto.getRandomValues(new Uint16Array(1)).at(0))
        .slice(-4)
        .padStart(4, "0"),
  };
}
