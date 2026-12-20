import { it, expect, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import {
  publicAddress,
  policy,
  decode,
  egress,
} from "../packages/node-core/egress";
const fake = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: fake.lookup }));
vi.mock("node:https", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:https")>()),
  get: fake.get,
}));
const api = {
  kind: "http",
  method: "GET",
  url: "https://api.bilibili.com/x/web-interface/nav",
  credentialProfile: "bilibili",
} as const;
const cdn = {
  kind: "http",
  method: "GET",
  url: "https://aisubtitle.hdslb.com/bfs/ai_subtitle/demo.json?auth_key=test",
} as const;
it("allows AI prod and CC subtitles but rejects traversal before URL normalization", () => {
  const check = (path: string) =>
    policy({ ...cdn, url: "https://aisubtitle.hdslb.com/bfs/" + path });
  expect(check("ai_subtitle/prod/abc123?auth_key=test").api).toBe(false);
  expect(check("subtitle/abc123.json").api).toBe(false);
  expect(() => check("ai_subtitle/prod/../abc123.json")).toThrow();
  expect(() => check("subtitle/%2e%2e/subtitle/abc123.json")).toThrow();
});
it("blocks special addresses including mapped and mixed DNS answers", async () => {
  for (const a of [
    "127.1.2.3",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.2",
    "169.254.169.254",
    "100.64.1.1",
    "0.1.2.3",
    "224.1.2.3",
    "255.255.255.255",
    "192.0.2.1",
    "198.18.1.1",
    "::1",
    "::",
    "fc00::1",
    "fe80::1",
    "ff00::1",
    "::ffff:127.0.0.1",
    "::ffff:0a00:1",
    "2001:db8::1",
  ])
    expect(publicAddress(a), a).toBe(false);
  expect(publicAddress("::ffff:8.8.8.8")).toBe(true);
  fake.lookup.mockResolvedValue([{ address: "8.8.8.8" }, { address: "::1" }]);
  await expect(
    egress(api, "fixture", new AbortController().signal),
  ).rejects.toThrow("dns");
  expect(fake.get).not.toHaveBeenCalled();
});
it("pins the checked IP, sends only API credentials and drops headers and redirects", async () => {
  fake.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
  let status = 200;
  fake.get.mockImplementation((_url, options, done) => {
    options.agent.options.lookup("", {}, (_e: unknown, ip: string) =>
      expect(ip).toBe("8.8.8.8"),
    );
    done(
      Object.assign(Readable.from([Buffer.from('{"hello":1}')]), {
        statusCode: status,
        headers: { "set-cookie": "fixture", authorization: "fixture" },
      }),
    );
    return new EventEmitter();
  });
  for (const req of [api, cdn]) {
    expect(await egress(req, "fixture", new AbortController().signal)).toEqual({
      hello: 1,
    });
    const opts = fake.get.mock.calls.at(-1)![1];
    expect(opts.headers.Cookie).toBe(req === api ? "fixture" : undefined);
    expect(opts.servername).toBe(new URL(req.url).hostname);
    expect(opts.rejectUnauthorized).toBe(true);
  }
  status = 302;
  await expect(
    egress(api, "fixture", new AbortController().signal),
  ).rejects.toThrow("status");
  for (const bad of [
    { ...cdn, credentialProfile: "bilibili" },
    { ...api, method: "POST" },
    { ...api, url: api.url + "?ext=x" },
    { ...api, url: api.url.replace(".com", ".com.invalid") },
    { ...api, url: api.url + "/extra" },
  ])
    expect(() => policy(bad)).toThrow();
});
it("bounds both raw and inflated bytes", async () => {
  const raw = Buffer.alloc(1048577);
  await expect(decode(Readable.from([raw]))).rejects.toThrow("limit");
  await expect(
    decode(Readable.from([gzipSync(raw)]), "gzip"),
  ).rejects.toThrow();
});
