import { readFileSync } from "node:fs";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";
import { it, expect, vi } from "vitest";
import {
  asArray,
  asRecord,
  dig,
} from "../../servers/tomato-novel/protocol/json";
import { TomatoError } from "../../servers/tomato-novel/errors";
import {
  sm3,
  aesEncrypt,
  aesDecrypt,
  pkcs7Unpad,
  b64decode,
  b64encode,
  gzipBytes,
  concatU8,
} from "../../servers/tomato-novel/protocol/crypto";
import {
  signFourGod,
  signNewGen,
  ladonTable,
} from "../../servers/tomato-novel/protocol/sign";
import {
  encodeQueryWaylon,
  urlEncodeWaylon,
  commonQuery,
  goEncodePairs,
  goEscape,
  decodeChapterItem,
  parseChapterHtml,
  type RuntimeDevice,
} from "../../servers/tomato-novel/protocol/device";
import {
  buildPublicCookieHeader,
  assertPublicCookieSafe,
  executeLaneCall,
  executeUserLaneCall,
  makePublicLane,
  makeUserLaneFromSession,
  type LaneRuntimePorts,
} from "../../servers/tomato-novel/protocol/lanes";
import type {
  HttpTransport,
  TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";
import { TomatoProtocolEngine } from "../../servers/tomato-novel/protocol/engine";
import {
  TOOL_API_IDS,
  MODAL_API_IDS,
  PROTOCOL_API_IDS,
  ALL_UPSTREAM_IDS,
  FALLBACK_CHAINS,
} from "../../servers/tomato-novel/protocol/catalog-ids";
import { manifest as tomatoManifest } from "../../servers/tomato-novel/manifest";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import { toToolSchema } from "../../shared/mcp";
import { signature } from "../../gateway/codemode";

const GOLDEN = {
  url: "https://api5-normal-sinfonlinea.fqnovel.com/reading/reader/batch_full/v?aid=1967&item_ids=7422904810468295192%2C7422904810468295193&book_id=7422707296066604094",
  bodyHex: "7b2268656c6c6f223a22e4b896e7958c222c226e223a317d",
  device: {
    device_id: "7123456789012345678",
    install_id: "8123456789012345678",
    cdid: "11111111-2222-3333-4444-555555555555",
    openudid: "0123456789abcdef",
    device_type: "23127PN0CC",
    os_version: "14",
    version_name: "6.1.7.32",
    version_code: "61732",
  },
  fourGod: {
    "x-khronos": "1798340000",
    "x-argus":
      "8oHL+riIqJzBdbkZ88a6AUP+a8pxhf80cm5A6Tn+ozNcV5ETQ0r79NZlOexXuYyXuOmqjwGkXdrsHL8BFKgaXaemZZHoJmvSg8Zf9Q9VSXK4br5Mcz56BM4B71jyYTurqClOVwVJiR3d+LIiEq5nCbT1CCRJ8DO9p7yN5YjNv05nVszmqT7VvGcQLqlWsh6epW159x2CE8BOfmtZMq5jRnRLjEIgL+f0/Mdzlt0n5iTiiJPWfRTHw70KCx9x1rqaXONgb2pXKjibqDfEZhxiHVtx",
    "x-ladon": "O0hVYtInKzLwx8JeazD3vgyMpIpEufCQ0AKIEzeMkV6K5MJG",
    "x-ss-req-ticket": "1798340000123",
    "sdk-version": "2",
    "passport-sdk-version": "50564",
    "x-xs-from-web": "0",
    "x-ss-stub": "22ee432de1607ddc46f8844670adc583",
  },
  j3: {
    url: "https://api5-normal-sinfonlinea.fqnovel.com/reading/reader/batch_full/v?aid=1967&item_ids=1%2C2&version_code=61732&version_name=6.1.7.32&ts=1798340000&_rticket=1798340000123",
    headers: {
      Accept: "application/json; charset=utf-8,application/x-protobuf",
      "x-xs-from-web": "0",
      "x-ss-req-ticket": "1798340000123",
      "x-tt-request-tag": "t=0;n=0",
      "sdk-version": "2",
      "passport-sdk-version": "50561",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-khronos": "1798340000",
      "x-ladon": "azB9oA==",
      "x-argus": "oH0waw==",
      "x-gorgon": "840411124001f71703175c6e92f2faccdfe4eb2751c095689e88",
      "x-helios": "ERITFIHWfZK/qNRtJxRTZO34C7QwGwlscl6yEWCY5kOXw5FN",
      "x-medusa":
        "o30wa1eVb5F3quxQdlf4G/eyUXMJCgABaTUNCg8QA8mBGE2APsnVdTQnd7GDRyePEYlsx0MZwE0E4xBJlIh8MfqIzVlIsa6jLmBIrC5JG5uf7ZyIoPABM86iwwIWTqumuTkh5Myp6hUdT7EbiMUwHUbGRvNSNe11jCmCp9NC+2NuPvEpiDX23AjgdirVv7stpF3xYTwxAxDXZPwsp3VhfS0kgKwqsQ9hahJzQ6/aaeH/zwVooJICEJMIp36Dwk6wxMUKXONI4ZmprqwFDVh1QmPTnvnIxLohd7gxOf9GSYhTCJIzPzvNU8GCWvSo8uAYjKRk6AYl1ia3hf+6OZtLDEhTOH409k48X6LW7o710ovjfy5tniZisByZHWN0Xa+IqnKPGqFlKQe3oRfg9yPM+UdPzAATQPdxen3/kXM5snVTW+lz+MegtdoZhtpppSFo7lBENi/Mqavdtzcv458w3eVPj0kt1h1kQI24ZoKVEK20aHZOUSpHK6BBA2GaYoUqzSkb9gE1J4tg9LCVLT+4yawZWZjLRSxHxzBXaDAr0ArtIdtqLc4f4taLP/Rv1xCcizCHDVASo2b1zNeDEc0FQkmFzavGMYB4hPxYzoefOGnDzLxpNiHTKvy18To8T7Ercc3IdBp62JCjORorIsd1V6FDmogPqDBCqAgzSE7q69bPT+jXd6gYE5fW+tRlP77Xf9V1G95EbEQsXBcGlxx4z97gs787SRMCgqyvs9+pnEVxGX7dUF3u/hpzdli045QKkjyXYpmRFaa60pQ1BALgtolTf+G/SwXuVl30yDvkuG1NQm7e8CCsbQ3wBZKLKxik4D9v7admj3WMQye+/SrUMUzfAdAMO/OVboT8MSRpt/svChIv8l1eKjQWklM2L4OUNVHz/PedSN6EqwnrQEUWgSQDpNt6vaPPpSAm6gkZsWzJ/k6Uo83ZmUwwzTMMbheJghTBQJ5IC8BhT+gy0SsiXodoQNl/hWj+3H8yBEKMHkgIQgn/p/j//6f5vwsM",
      "Content-Type": "application/json; charset=UTF-8",
      "x-ss-stub": "22EE432DE1607DDC46F8844670ADC583",
    },
  },
  ladonFixed: "AQIDBDyFOXXOPsoZ+P8vwOtW2nqbuge4sBwUJsyHVivhtMsH",
  sm3Abc: "66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0",
};

const DEV: RuntimeDevice = {
  ...GOLDEN.device,
  channel: "xiaomi_1967_64",
  device_brand: "Xiaomi",
  os_api: "34",
  resolution: "1200*2670",
  dpi: "460",
  keyBytes: new Uint8Array(16).fill(7),
  keyver: 3,
};

function makeTrRes(
  status: number,
  bodyText: string,
  headers: Record<string, string> = {},
): TransportResponse {
  const bytes = new TextEncoder().encode(bodyText);
  const h = new Headers({ "content-type": "application/json", ...headers });
  return {
    status,
    headers: h,
    setCookies: h.getSetCookie(),
    body: bytes,
    json() {
      return JSON.parse(bodyText);
    },
    text() {
      return bodyText;
    },
  };
}

function mockPorts(
  handler: (
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: Uint8Array,
  ) => TransportResponse | Promise<TransportResponse>,
  opts?: { userJar?: Record<string, string>; sessionStatus?: string },
) {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: Uint8Array | undefined;
  }[] = [];
  const transport: HttpTransport = {
    async send(req) {
      calls.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body,
      });
      return handler(req.url, req.method, req.headers, req.body);
    },
  };
  const saveUserJar = vi.fn(async () => {});
  const ports: LaneRuntimePorts = {
    transport,
    getDevice: async (kind) =>
      kind === "j3"
        ? {
            ...DEV,
            version_code: "61732",
            version_name: "6.1.7.32",
            device_type: "23127PN0CC",
          }
        : DEV,
    getUserSession: async () => ({
      status: opts?.sessionStatus ?? (opts?.userJar ? "active" : "unbound"),
      jar: opts?.userJar ?? {},
      epoch: 1,
    }),
    saveUserJar,
  };
  return { ports, calls, saveUserJar };
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % mod;
    exp >>= 1n;
    base = (base * base) % mod;
  }
  return r;
}
function beBytes(n: bigint): Uint8Array {
  const hex = n
    .toString(16)
    .padStart(Math.ceil(n.toString(16).length / 2) * 2, "0");
  return new Uint8Array(Buffer.from(hex, "hex"));
}

it("matches golden SM3, Maicy four-god and J3 8404 signatures byte-for-byte", () => {
  expect(Buffer.from(sm3("abc")).toString("hex")).toBe(GOLDEN.sm3Abc);
  expect(
    ladonTable(1798340000, "1611921764", "1967", new Uint8Array([1, 2, 3, 4])),
  ).toBe(GOLDEN.ladonFixed);

  const pool = new Uint8Array(32);
  for (let i = 0; i < 32; i++) pool[i] = (i * 13 + 7) & 0xff;
  const body = new Uint8Array(Buffer.from(GOLDEN.bodyHex, "hex"));
  const four = signFourGod(GOLDEN.url, body, GOLDEN.device, {
    khronos: 1798340000,
    nowMs: 1798340000123,
    randVal: pool.slice(0, 4),
    ladonRand4: pool.slice(4, 8),
  });
  expect(four).toEqual(GOLDEN.fourGod);
  expect(
    Object.keys(four).filter((k) => k.toLowerCase() === "x-ss-req-ticket"),
  ).toEqual(["x-ss-req-ticket"]);

  const j3 = signNewGen(
    "https://api5-normal-sinfonlinea.fqnovel.com/reading/reader/batch_full/v?aid=1967&item_ids=1%2C2&version_code=61732&version_name=6.1.7.32",
    body,
    GOLDEN.device,
    {
      nowMillis: 1798340000123,
      entropyBytes: new Uint8Array([...Array(16).keys()].map((i) => i + 5)),
      versionName: "6.1.7.32",
    },
  );
  expect(j3.url).toBe(GOLDEN.j3.url);
  expect(j3.headers).toEqual(GOLDEN.j3.headers);
  expect(j3.headers["x-gorgon"]?.startsWith("8404")).toBe(true);
});

it("keeps the three query encoders distinct and non-interchangeable", () => {
  const q = { query: "剑来 a!b", item_ids: "1,2", aid: "1967" };
  const go = goEncodePairs(Object.entries(q), true);
  const way = encodeQueryWaylon(q);
  const usp = new URLSearchParams(q).toString();
  expect(goEscape("a b")).toBe("a+b");
  expect(urlEncodeWaylon("a b")).toBe("a%20b");
  expect(go).toContain("item_ids=1,2");
  expect(go).not.toBe(way);
  expect(way).not.toBe(usp);
  expect(commonQuery(DEV, 1798340000123).iid).toBe(DEV.install_id);
});

it("parses trusted shares and deep links without transport", async () => {
  const h = mockPorts(() => {
    throw Error("unexpected fetch");
  });
  const pub = new TomatoProtocolEngine(h.ports, AbortSignal.timeout(5000)).pub;
  for (const url of [
    "https://changdunovel.com/wap/share-v2.html?a=1&book_id=123456&item_id=789",
    "https://www.fanqienovel.com/share-v2.html?book_id=123456&item_id=789",
    "dragon1967://bookDetail?bookId=123456&itemId=789",
  ])
    await expect(pub.resolveLink(url)).resolves.toMatchObject({
      book_id: "123456",
      item_id: "789",
      live: false,
    });
  for (const url of [
    "https://fanqienovel.com.invalid/share-v2.html?book_id=123456",
    "dragon1967://bookDetail",
  ])
    await expect(pub.resolveLink(url)).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  expect(h.calls).toHaveLength(0);
});

it("extracts nested comment and reply ids and requests exclusive writes", async () => {
  for (const [key, field] of [
    ["comment_info", "comment_id"],
    ["reply", "reply_id"],
    ["reply_info", "reply_id"],
  ] as const) {
    const h = mockPorts(
      () =>
        makeTrRes(
          200,
          JSON.stringify({ code: 0, data: { [key]: { [field]: "987" } } }),
        ),
      { userJar: { sessionid: "test" } },
    );
    h.ports.laneGate = async (_lane, _pace, send, exclusive) => {
      expect(exclusive).toBe(true);
      return send();
    };
    const usr = new TomatoProtocolEngine(h.ports, AbortSignal.timeout(5000))
      .usr;
    const result = await usr.communityWrite(
      key === "comment_info" ? "add_para_comment" : "add_reply",
      {
        book_id: "123456",
        item_id: "123457",
        text: "内容",
        reply_to_comment_id: "1",
        reply_to_user_id: "2",
        para_index: 0,
      },
    );
    if (key === "comment_info")
      expect(result.data).toMatchObject({ comment_id: "987" });
    else
      expect(result.data).toMatchObject({
        reply_id: "987",
        parent_comment_id: "1",
      });
  }
});

it("checks account epoch on dispatch and separates parameter errors from expiry", async () => {
  const h = mockPorts(() => makeTrRes(200, '{"code":-1}'), {
    userJar: { sessionid: "test" },
  });
  const expired = vi.fn(async () => {});
  h.ports.markUserExpired = expired;
  const usr = new TomatoProtocolEngine(h.ports, AbortSignal.timeout(5000)).usr;
  await expect(usr.shelfList("history", {})).rejects.toMatchObject({
    opts: { httpStatus: 200, upstreamCode: -1 },
  });
  expect(expired).not.toHaveBeenCalled();
  const callsBeforeEpoch = h.calls.length;
  h.ports.laneGate = async (_lane, _pace, send) => {
    h.ports.getUserSession = async () => ({
      epoch: 2,
      status: "active",
      jar: { sessionid: "new" },
    });
    return send();
  };
  await expect(usr.shelfList("history", {})).rejects.toMatchObject({
    code: "TOOL_NOT_ALLOWED",
  });
  expect(h.calls).toHaveLength(callsBeforeEpoch);
});

it("stops chapter fallback on throttling", async () => {
  const h = mockPorts(() => makeTrRes(429, "{}"));
  const pub = new TomatoProtocolEngine(h.ports, AbortSignal.timeout(5000)).pub;
  await expect(pub.readChapter("123456", "123457")).rejects.toMatchObject({
    code: "RATE_LIMITED",
  });
  expect(h.calls).toHaveLength(1);
});

it("enforces PublicLane cookie ban and UserLane session + CSRF host rules", async () => {
  expect(buildPublicCookieHeader("none", "123")).toBeNull();
  expect(buildPublicCookieHeader("install_id", "123")).toBe("install_id=123");
  expect(() => assertPublicCookieSafe("sessionid=secret")).toThrow();
  expect(() =>
    assertPublicCookieSafe("x=1; passport_csrf_token=abc"),
  ).toThrow();

  const { ports, calls } = mockPorts(() => makeTrRes(200, '{"code":0}'));
  const lane = makePublicLane("maicy", "none");
  await executeLaneCall(
    {
      apiId: "API-070",
      lane: "public",
      host: "https://api5-normal-sinfonlineb.fqnovel.com",
      path: "/p",
      sign: "maicy",
      bag: "reading724",
      cookieMode: "none",
      headers: { Cookie: "sessionid=evil", "X-Test": "1" },
    },
    ports,
    AbortSignal.timeout(1000),
    lane,
  );
  expect(calls[0]!.headers["Cookie"]).toBeUndefined();
  expect(
    Object.keys(calls[0]!.headers).map((k) => k.toLowerCase()),
  ).not.toContain("cookie");

  await executeLaneCall(
    {
      apiId: "API-088",
      lane: "public",
      host: "https://api5-normal-sinfonlineb.fqnovel.com",
      path: "/p",
      sign: "maicy",
      bag: "reading724",
      cookieMode: "install_id",
    },
    ports,
    AbortSignal.timeout(1000),
    makePublicLane("maicy", "install_id"),
  );
  expect(calls[1]!.headers["Cookie"]).toBe(`install_id=${DEV.install_id}`);

  expect(() => makeUserLaneFromSession(null)).toThrow(TomatoError);
  expect(() =>
    makeUserLaneFromSession({
      status: "expired",
      jar: { sessionid: "x" },
      epoch: 1,
    }),
  ).toThrow();
  expect(() =>
    makeUserLaneFromSession({
      status: "active",
      jar: { foo: "bar" },
      epoch: 1,
    }),
  ).toThrow();

  let fetched = false;
  const emptyPorts: LaneRuntimePorts = {
    ...ports,
    transport: {
      async send() {
        fetched = true;
        return makeTrRes(200, "{}");
      },
    },
  };
  await expect(
    executeUserLaneCall(
      {
        apiId: "API-123",
        lane: "user",
        host: "https://api5-normal-sinfonlineb.fqnovel.com",
        path: "/p",
      },
      emptyPorts,
      AbortSignal.timeout(1000),
    ),
  ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
  expect(fetched).toBe(false);

  const userPorts = mockPorts(
    () => makeTrRes(200, '{"code":0}', { "Set-Cookie": "newk=newv; Path=/" }),
    {
      userJar: { sessionid: "s3cr3t", passport_csrf_token: "csrf123" },
    },
  );
  await executeUserLaneCall(
    {
      apiId: "API-134",
      lane: "user",
      host: "https://fanqienovel.com",
      path: "/reading/bookapi/bookshelf/add/v:version/",
      sign: "none",
      web: true,
      csrf: true,
      bodyObj: { a: 1 },
    },
    userPorts.ports,
    AbortSignal.timeout(1000),
  );
  expect(userPorts.calls[0]!.headers["x-tt-passport-csrf-token"]).toBe(
    "csrf123",
  );
  expect(userPorts.calls[0]!.headers["Cookie"]).toContain("sessionid=s3cr3t");
  expect(userPorts.saveUserJar).toHaveBeenCalled();

  await executeUserLaneCall(
    {
      apiId: "API-140",
      lane: "user",
      host: "https://reading.snssdk.com",
      path: "/p",
      sign: "none",
      web: true,
      csrf: true,
    },
    userPorts.ports,
    AbortSignal.timeout(1000),
  );
  expect(
    userPorts.calls[1]!.headers["x-tt-passport-csrf-token"],
  ).toBeUndefined();
});

it("decrypts AES items, parses <p idx> paragraphs and rejects PUA or empty bodies", () => {
  const html =
    '<p idx="10">第一段正文内容足够长且清晰，确保长度大于五十个字符满足解密验收。</p><p idx="12">第二段正文内容也足够长用于解析段落号。</p><img src="https://img.test/a.png">';
  const key = new Uint8Array(16).fill(5);
  const iv = new Uint8Array(16).fill(9);
  const ct = aesEncrypt(
    gzipBytes(new TextEncoder().encode(html)),
    key,
    iv,
    true,
  );
  const enc = b64encode(concatU8(iv, ct));
  const dec = decodeChapterItem(
    { content: enc, crypt_status: 0, title: "t" },
    key,
  );
  expect(dec.ok).toBe(true);
  expect(dec.puaCount).toBe(0);
  const parsed = parseChapterHtml(dec.text!);
  expect(parsed.valid).toBe(true);
  expect(parsed.paragraphs.map((p) => p.idx)).toEqual([10, 12]);
  expect(parsed.images).toEqual([{ url: "https://img.test/a.png" }]);

  expect(parseChapterHtml('<p idx="1">\uE000乱码</p>').valid).toBe(false);
  expect(parseChapterHtml("   ").valid).toBe(false);
});

it.each([
  [1, 1],
  ["1", 1],
  [undefined, 0],
] as const)(
  "fetchBatch155 handles crypt_status %j",
  async (crypt_status, expected) => {
    const id = "7777777777777777777";
    const content = "<p>" + "章节正文".repeat(20) + "</p>";
    const { ports } = mockPorts(() =>
      makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: { [id]: { code: 0, crypt_status, content } },
        }),
      ),
    );
    const engine = new TomatoProtocolEngine(ports, AbortSignal.timeout(5000));
    const batch = await engine.pub.fetchBatch155("7422707296066604094", [id]);
    expect(batch.cleanCount).toBe(expected);
  },
);

it("uses the fallback only on failure and keeps raw integer tokens through the directory and summaries", async () => {
  const replies = (id: string) =>
    parseBigIntJson(
      readFileSync(`tests/fixtures/tomato/contracts/API-${id}.json`, "utf8"),
    ) as unknown[];
  const a = replies("089"),
    b = replies("157"),
    c = replies("092");
  const queue = [a[0], a[1], a[3], b[1], a[2], b[0], c[0], c[5]];
  const { ports, calls } = mockPorts(() =>
    makeTrRes(200, JSON.stringify(queue.shift())),
  );
  const pub = new TomatoProtocolEngine(ports, AbortSignal.timeout(5000)).pub;
  const item_id = "9007199254740993";
  expect(await pub.directory("7")).toMatchObject({
    items: [{ item_id, title: "章甲" }],
  });
  expect((await pub.directory("7")).items).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(await pub.directory("7")).toMatchObject({
    viaFallback: true,
    items: [],
  });
  expect(await pub.directory("7")).toMatchObject({
    viaFallback: true,
    items: [{ item_id, title: "章乙" }],
  });
  expect((await pub.summaries("7", ["1", item_id])).data).toMatchObject([
    { item_id, summary: "乙" },
    { item_id: "1", summary: "甲" },
  ]);
  expect((await pub.summaries("7", ["1", item_id])).data).toEqual([
    { item_id, summary: "乙" },
  ]);
});
it("retains summary and shelf diagnostics before consumers handle failure", async () => {
  const replies = [
    { code: 0, data: [{ item_id: 3, summary: "sentinel" }] },
    { code: 0, data: {} },
    { code: 0, data: { detail_list: [{ book_id: 8, book_name: "sentinel" }] } },
  ];
  const { ports } = mockPorts(
    () => makeTrRes(200, JSON.stringify(replies.shift())),
    { userJar: { sessionid: "fixture" } },
  );
  const events: unknown[] = [];
  const engine = new TomatoProtocolEngine(
    { ...ports, observe: (event) => events.push(event) },
    AbortSignal.timeout(5000),
  );
  await expect(engine.pub.summaries("7", ["1"])).rejects.toThrow();
  await engine.usr.shelfList("shelf", {});
  await engine.usr.shelfList("enrich", { books: [{ book_id: "7" }] });
  expect(events).toEqual([
    { endpoint: "API-092", outcome: "semantic" },
    { endpoint: "API-123", outcome: "shape" },
    { endpoint: "API-130", outcome: "semantic" },
  ]);
});
it("isolates throwing observers from valid and recovered reads", async () => {
  const queue = [
    { code: 0, data: { item_data_list: [] } },
    { code: null },
    { code: 0, data: { item_list: [] } },
  ];
  const { ports } = mockPorts(() =>
    makeTrRes(200, JSON.stringify(queue.shift())),
  );
  let attempts = 0;
  const pub = new TomatoProtocolEngine(
    {
      ...ports,
      observe() {
        attempts++;
        throw Error("sentinel");
      },
    },
    AbortSignal.timeout(5000),
  ).pub;
  expect((await pub.directory("7")).items).toEqual([]);
  expect(await pub.directory("7")).toMatchObject({
    viaFallback: true,
    items: [],
  });
  expect(attempts).toBe(3);
});
it("preserves direct API-092 summary arrays", async () => {
  const data = [{ item_id: "777", summary: "example" }];
  const { ports } = mockPorts(() =>
    makeTrRes(200, JSON.stringify({ code: 0, data })),
  );
  const engine = new TomatoProtocolEngine(ports, AbortSignal.timeout(5000));
  expect((await engine.pub.summaries("123", ["777"])).data).toEqual(data);
});

it("executes the 4 fallback chains including CM 156 and never auto-retries writes", async () => {
  const html =
    '<p idx="0">这是一段足够长的章节正文内容，用于通过非空校验门槛，确保测试章节完全有效可读取。</p><p idx="3">宁姚与萧炎在剑气长城相遇。</p>';
  const chPorts = mockPorts((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/reader/content/v1"))
      return makeTrRes(200, '{"code":0,"data":{"content":"short"}}');
    if (u.pathname.endsWith("/reader/full/v"))
      return makeTrRes(200, '{"code":0,"data":{"content":"Invalid"}}');
    if (u.pathname.endsWith("/reader/batch_full/v")) {
      return makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: {
            "7777777777777777777": { code: 0, crypt_status: 1, content: html },
          },
        }),
      );
    }
    return makeTrRes(200, "{}");
  });
  const eng = new TomatoProtocolEngine(
    chPorts.ports,
    AbortSignal.timeout(5000),
  );
  const ch = await eng.pub.readChapter(
    "7422707296066604094",
    "7777777777777777777",
  );
  expect(ch.route).toBe("155");
  expect(ch.parsed.paragraphs[1]!.idx).toBe(3);
  const hosts = chPorts.calls.map((c) => new URL(c.url).pathname);
  const i104 = hosts.findIndex((p) => p.endsWith("/reader/content/v1"));
  const i154 = hosts.findIndex((p) => p.endsWith("/reader/full/v"));
  const i155 = hosts.findIndex((p) => p.endsWith("/reader/batch_full/v"));
  expect(i104).toBeGreaterThanOrEqual(0);
  expect(i104).toBeLessThan(i154);
  expect(i154).toBeLessThan(i155);
  for (const c of chPorts.calls) {
    expect(c.headers["Cookie"] ?? "").not.toContain("sessionid");
  }

  // Chain order 104 -> 154 -> 155 -> 156 when all fail, and CM 156 success decrypt.
  let cmMode: "fail" | "ok" = "fail";
  let cmKeyForMock: { pubA: Uint8Array; bB64: string; cB64: string } | null =
    null;
  const CM_P = BigInt(
    "0xffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca237327ffffffffffffffff",
  );
  const failAll = mockPorts((url, _m, _h, body) => {
    const p = new URL(url).pathname;
    if (p.endsWith("/novelfm/playerapi/full/mget/v1/")) {
      if (cmMode === "ok" && body) {
        // Compute server shared secret from client key field inside buildCmRequest-equivalent mock
        const bObj = JSON.parse(new TextDecoder().decode(body));
        const cmKeyRaw = b64decode(bObj.key);
        const master = new Uint8Array(
          Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex"),
        );
        // Extract AES key from CM key field by reproducing DH_REQ_KEY: decrypt outer wrapper using request's own server? Use exported decrypt via test helper below.
        const pubA = pkcs7Unpad(
          aesDecrypt(cmKeyRaw.slice(16), master, cmKeyRaw.slice(0, 16), false),
        );
        const privB = 1234567n;
        const B = modPow(2n, privB, CM_P);
        const S = modPow(
          BigInt("0x" + Buffer.from(pubA).toString("hex")),
          privB,
          CM_P,
        );
        const key32 = beBytes(S).slice(0, 32);
        const iv = new Uint8Array(16).fill(3);
        const ct = aesEncrypt(new TextEncoder().encode(html), key32, iv, true);
        const payload = JSON.stringify({
          code: 0,
          data: {
            item_infos: {
              "7777777777777777777": {
                key: b64encode(beBytes(B)),
                content: b64encode(concatU8(iv, ct)),
                title: "t",
              },
            },
          },
        });
        void cmKeyForMock;
        return makeTrRes(200, payload);
      }
      return makeTrRes(200, '{"code":0,"data":{}}');
    }
    return makeTrRes(200, '{"code":0}');
  });
  const engFail = new TomatoProtocolEngine(
    failAll.ports,
    AbortSignal.timeout(5000),
  );
  await expect(
    engFail.pub.readChapter("7422707296066604094", "7777777777777777777"),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const order = failAll.calls.map((c) => new URL(c.url).pathname);
  expect(order.findIndex((p) => p.endsWith("/reader/content/v1"))).toBeLessThan(
    order.findIndex((p) => p.endsWith("/reader/full/v")),
  );
  expect(order.findIndex((p) => p.endsWith("/reader/full/v"))).toBeLessThan(
    order.findIndex((p) => p.endsWith("/reader/batch_full/v")),
  );
  expect(
    order.findIndex((p) => p.endsWith("/reader/batch_full/v")),
  ).toBeLessThan(order.findIndex((p) => p.includes("full/mget")));

  cmMode = "ok";
  const cmCh = await engFail.pub.readChapter(
    "7422707296066604094",
    "7777777777777777777",
  );
  expect(cmCh.route).toBe("156");
  expect(cmCh.parsed.plainText).toContain("宁姚");

  // Directory chain 089 code != 0 -> 157.
  const dirPorts = mockPorts((url) => {
    if (url.includes("/directory/all_items/v"))
      return makeTrRes(200, '{"code":500}');
    if (url.includes("/directory/list/v1/"))
      return makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: {
            item_list: [{ item_id: "7777777777777777777", title: "第1章" }],
          },
        }),
      );
    return makeTrRes(200, "{}");
  });
  const dir = await new TomatoProtocolEngine(
    dirPorts.ports,
    AbortSignal.timeout(5000),
  ).pub.directory("7422707296066604094");
  expect(dir.viaFallback).toBe(true);
  expect(dir.items[0]!.item_id).toBe("7777777777777777777");

  // Search chain: 070 abnormal 0-byte body -> 160; genuine empty code 0 does not fallback.
  let searchMode: "empty_packet" | "empty_result" = "empty_packet";
  const sPorts = mockPorts((url) => {
    if (url.includes("/search/tab/v"))
      return searchMode === "empty_packet"
        ? makeTrRes(200, "")
        : makeTrRes(200, '{"code":0,"search_tabs":[]}');
    if (url.includes("fanqiesdk.com/api/novel/channel"))
      return makeTrRes(200, '{"code":0,"data":{"books":[1]}}');
    return makeTrRes(200, "{}");
  });
  const sEng = new TomatoProtocolEngine(
    sPorts.ports,
    AbortSignal.timeout(5000),
  );
  const sr = await sEng.pub.search("search", {
    query: "剑来",
    offset: 0,
    limit: 10,
  });
  expect(sr.viaFallback).toEqual(["API-160"]);
  const beforeCalls = sPorts.calls.length;
  searchMode = "empty_result";
  const sr2 = await sEng.pub.search("search", {
    query: "剑来",
    offset: 0,
    limit: 10,
  });
  expect(sr2.viaFallback).toBeUndefined();
  expect(sPorts.calls.length - beforeCalls).toBe(1);

  // Community 105 -> 106 and 111 -> 159 on numeric code 110001.
  const cPorts = mockPorts((url) => {
    if (url.includes("ugc/novel_comment/book/v2/"))
      return makeTrRes(
        200,
        '{"code":0,"data":{"comment":[{"comment_id":"1","text":"hi"}],"comment_cnt":20,"has_more":true,"next_offset":10}}',
      );
    if (url.includes("novel_comment/item/"))
      return makeTrRes(200, '{"code":0}');
    if (url.includes("ugc/idea/comment_list/v/"))
      return makeTrRes(
        200,
        '{"code":0,"data":{"comments":[{"comment_id":"2","text":"hi"}]}}',
      );
    return makeTrRes(200, '{"code":110001}');
  });
  const cEng = new TomatoProtocolEngine(
    cPorts.ports,
    AbortSignal.timeout(5000),
  );
  const cr = await cEng.pub.communityRead("book_reviews", {
    book_id: "7422707296066604094",
    limit: 10,
    offset: 0,
  });
  expect(cr.fallbackUsed).toBe(true);
  expect(asRecord(asArray(dig(cr.json, "data", "comment"))[0]).text).toBe("hi");
  const pr = await cEng.pub.communityRead("para_comments", {
    book_id: "7422707296066604094",
    item_id: "7777777777777777777",
    para_index: 3,
    item_version: "1",
    sort: "latest",
    limit: 10,
    offset: 0,
  });
  expect(pr.fallbackUsed).toBe(true);
  const lastParam = (name: string) =>
    new URL(cPorts.calls.at(-1)!.url).searchParams.get(name);
  expect(lastParam("sort")).toBe("3");
  await cEng.pub.communityRead("chapter_comments", {
    book_id: "1",
    item_id: "2",
    sort: "latest",
  });
  expect(lastParam("sort")).toBe("3");

  expect(new URL(cPorts.calls.at(-1)!.url).pathname).toBe(
    "/reading/ugc/novel_comment/item/v2/",
  );
  expect(lastParam("need_reply")).toBe("0");
  expect(cPorts.calls.at(-1)!.headers.Cookie).toBeUndefined();
  // Write operations: exactly one POST attempt on network failure, no auto retry.
  const wPorts = mockPorts(
    () => {
      throw new TomatoError("TIMEOUT", "network timeout", { retryable: true });
    },
    { userJar: { sessionid: "abc", passport_csrf_token: "tok" } },
  );
  const uEng = new TomatoProtocolEngine(wPorts.ports, AbortSignal.timeout(5000))
    .usr;
  for (const run of [
    () =>
      uEng.communityWrite("add_book_review", {
        book_id: "7422707296066604094",
        text: "书评",
        score: 8,
      }),
    () =>
      uEng.communityWrite("add_para_comment", {
        book_id: "7422707296066604094",
        item_id: "7777777777777777777",
        para_index: 1,
        text: "段评",
      }),
    () =>
      uEng.communityWrite("add_reply", {
        book_id: "7422707296066604094",
        item_id: "7777777777777777777",
        para_index: 1,
        reply_to_comment_id: "1",
        reply_to_user_id: "2",
        text: "回复",
      }),
    () => uEng.communityWrite("react", { object_id: "1", reaction: "like" }),
    () => uEng.shelfWrite("add", ["7422707296066604094"], { now: 1 }),
    () => uEng.shelfWrite("remove", ["7422707296066604094"], { now: 1 }),
    () =>
      uEng.shelfWrite("move_group", ["7422707296066604094"], {
        now: 1,
        group_name: "G",
      }),
    () =>
      uEng.progressUpload({
        book_id: "7422707296066604094",
        item_id: "7777777777777777777",
        paragraph_id: 3,
        progress_rate: 0.3,
        paragraph_offset: 0,
        read_timestamp_ms: 1,
      }),
  ]) {
    const start = wPorts.calls.length;
    await expect(run()).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(wPorts.calls.length - start).toBe(1);
  }

  const bodies: any[] = [];
  const okPorts = mockPorts(
    (url, _m, headers, body) => {
      bodies.push({
        url,
        headers,
        body: body ? JSON.parse(new TextDecoder().decode(body)) : null,
      });
      return makeTrRes(200, '{"code":0,"data":{"comment_id":"99"}}');
    },
    { userJar: { sessionid: "abc", passport_csrf_token: "tok" } },
  );
  const okU = new TomatoProtocolEngine(okPorts.ports, AbortSignal.timeout(5000))
    .usr;
  await okU.communityWrite("add_reply", {
    book_id: "7422707296066604094",
    item_id: "7777777777777777777",
    para_index: 5,
    reply_to_comment_id: "1",
    reply_to_user_id: "2",
    text: "回复",
  });
  expect(bodies[0].body.comment_type).toBeUndefined();
  expect(new URL(bodies[0].url).searchParams.get("iid")).not.toBe("0");
  expect(bodies[0].headers["Cookie"]).toContain("sessionid=abc");
  await okU.communityWrite("add_para_comment", {
    book_id: "7422707296066604094",
    item_id: "7777777777777777777",
    para_index: 5,
    text: "段评",
  });
  expect(bodies[1].body).toMatchObject({
    group_type: 15,
    data_type: 1,
    commit_source: 2,
    comment_type: 0,
  });
  await okU.shelfWrite("add", ["7422707296066604094"], { now: 123 });
  expect(bodies[2].headers["x-tt-passport-csrf-token"]).toBe("tok");
  expect(new URL(bodies[2].url).searchParams.get("version_code")).toBe("57700");

  // batch_full hard cap: 31 rejected locally without any HTTP request.
  const beforeCap = chPorts.calls.length;
  await expect(
    eng.pub.fetchBatch155(
      "7422707296066604094",
      Array.from({ length: 31 }, (_, i) => String(1000 + i)),
    ),
  ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
  expect(chPorts.calls.length).toBe(beforeCap);
});

it("reads author topics on both lanes and never sends account cookies to public shelves", async () => {
  const { ports, calls } = mockPorts(
    (url) =>
      makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: url.includes("person/bookshelf")
            ? { total: 0, items: null, has_more: false }
            : {
                common_list_info: { has_more: false },
                data_list: Array.from({ length: 50 }, (_, i) => ({
                  data_type: 6,
                  topic: {
                    topic_id: String(100 + i),
                    common: { content: { pure_text: "寄语", text: "富文本" } },
                    stat: { comment_count: 7, digg_count: 2, show_pv: 10 },
                  },
                })),
              },
        }),
      ),
    { userJar: { sessionid: "mock" } },
  );
  const { pub, usr } = new TomatoProtocolEngine(
    ports,
    AbortSignal.timeout(5000),
  );
  const query = { userId: "2_123", cursor: "", tab: 2, sub: 101 };
  for (const page of [
    await pub.userProfile(query),
    await usr.ownProfile({ ...query, userId: "123" }),
  ]) {
    expect(page.scanned).toBe(50);
    expect(page.items).toHaveLength(50);
    expect(page.items[0]).toMatchObject({
      id: "100",
      data_type: 6,
      text: "寄语",
      reply_count: 7,
      digg_count: 2,
      show_pv: 10,
    });
  }
  await pub.publicShelf("2_123", "玄幻", 3, 5);
  expect(calls[2]?.headers.Cookie).toBeUndefined();
  expect(Object.fromEntries(new URL(calls[2]!.url).searchParams)).toMatchObject(
    { user_id: "2_123", tab_name: "玄幻", offset: "3", count: "5" },
  );
});
it("reads App shelf extras and falls back only on failed Web chapter lists", async () => {
  const { ports, calls } = mockPorts(
    (url) =>
      makeTrRes(
        200,
        JSON.stringify(
          url.includes("fanqienovel.com")
            ? { code: -1 }
            : { code: 0, data: { item_progress_list: [{ item_id: "42" }] } },
        ),
      ),
    { userJar: { sessionid: "mock", passport_csrf_token: "mock" } },
  );
  const { usr } = new TomatoProtocolEngine(ports, AbortSignal.timeout(5000));
  expect(
    (await usr.progressList("read_chapters", { book_id: "99" })).list,
  ).toEqual(["42"]);
  const body = () => JSON.parse(new TextDecoder().decode(calls.at(-1)?.body));
  expect(body()).toEqual({
    book_id: "99",
    book_type: 0,
    clientItemProgressTime: [],
  });
  await usr.shelfList("panel_info", {
    book_ids: ["7422707296066604094", "123"],
  });
  expect(new TextDecoder().decode(calls.at(-1)?.body)).toBe(
    '{"book_list":[{"book_id":7422707296066604094,"book_type":0},{"book_id":123,"book_type":0}]}',
  );
  const sent = calls.length;
  for (const id of ["01", "1,2", "9223372036854775808"])
    await expect(
      usr.shelfList("panel_info", { book_ids: [id] }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(calls).toHaveLength(sent);
  for (const [view, key, value] of [
    ["topping", "min_data_version", "0"],
    ["tabs", "session_data", ""],
    ["subscriptions", "tab_type", "7"],
  ] as const) {
    await usr.shelfList(view, { offset: 0, limit: 15, tab_type: 7 });
    expect(new URL(calls.at(-1)!.url).searchParams.get(key)).toBe(value);
  }
});
it("isolates public profiles, validates rank IDs and drops compound front-page filters", async () => {
  const { ports, calls } = mockPorts(
    () =>
      makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: {
            tabs: [
              {
                name: "讨论",
                tab_type: 17,
                sub_tabs: [{ name: "章评", tab_type: 97 }],
              },
            ],
            common_list_info: { has_more: false },
            data_list: [
              {
                data_type: 3,
                post: {
                  post_id: "23",
                  stat: { digg_count: 5, show_pv: 22 },
                  user_info: { user_id: "private-marker" },
                },
              },
              {
                data_type: 4,
                comment: {
                  comment_id: "35",
                  common: { content: { text: "test" } },
                  stat: { reply_count: 4 },
                  book_info: { pic: "private-marker" },
                },
              },
            ],
          },
        }),
      ),
    { userJar: { sessionid: "mock" } },
  );
  const { pub, usr } = new TomatoProtocolEngine(
    ports,
    AbortSignal.timeout(5000),
  );
  const p = await pub.userProfile({ userId: "2_123", cursor: "" });
  expect(p.tabs[0]).toMatchObject({
    tab_type: 17,
    sub_tabs: [{ tab_type: 97 }],
  });
  expect(p.items).toMatchObject([
    { id: "23", digg_count: 5, show_pv: 22 },
    { id: "35", text: "test", reply_count: 4 },
  ]);
  expect(JSON.stringify(p)).not.toContain("private-marker");
  expect(calls[0]?.headers.Cookie).toBeUndefined();
  expect(calls[0]?.url).toContain("/user/profile/2_123/v1");
  await usr.ownProfile({ userId: "123", cursor: "", tab: 17, sub: 97 });
  expect(calls[1]?.headers.Cookie).toContain("sessionid=");
  const body = () => new TextDecoder().decode(calls.at(-1)?.body);
  expect(JSON.parse(body())).toMatchObject({
    tab_type: 17,
    sub_tab_type: 97,
    comment_source: 1506,
  });
  await usr.shelfFolders(0, "7433000000000000001");
  expect(body()).toContain('"folder_id":7433000000000000001');
  await usr.readStatDetail("123");
  expect(calls.at(-1)?.url).toContain("book_id=123");
  const bounds = { offset: 0, limit: 10 };
  await expect(pub.discover("rank", bounds)).rejects.toThrow("cell_id");
  await pub.discover("rank", {
    ...bounds,
    cell_id: "72",
    algo_type: 104,
    rank_sub_info_id: 37,
  });
  const query = () => new URL(calls.at(-1)!.url).searchParams;
  expect(query().get("cell_id")).toBe("72");
  expect(query().get("algo_type")).toBe("104");
  expect(query().get("rank_sub_info_type")).toBe("1");
  await pub.discover("category_books", {
    ...bounds,
    selection: { category_id: "1", selected_items: "77" },
    query_gender: 0,
    book_status: 0,
    sort_by: 76,
  });
  expect(query().has("selected_items")).toBe(false);
  expect(query().get("book_status")).toBe("0");
  expect(query().get("sort_by")).toBe("76");
});
it("partitions upstream API IDs disjointly and keeps tool contracts strict", () => {
  const names = tomatoTools.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
  expect(tomatoManifest.tools.map((t) => t.name)).toEqual(names);
  for (const t of tomatoTools) {
    expect(typeof t.annotations?.readOnlyHint).toBe("boolean");
  }

  const exclusive = Object.values(TOOL_API_IDS).flat();
  const sets: ReadonlySet<(typeof ALL_UPSTREAM_IDS)[number]>[] = [
    new Set(exclusive),
    new Set(MODAL_API_IDS),
    new Set(PROTOCOL_API_IDS),
  ];
  expect(sets[0]!.size).toBe(exclusive.length);
  expect(sets[1]!.size).toBe(MODAL_API_IDS.length);
  expect(sets[2]!.size).toBe(PROTOCOL_API_IDS.length);
  for (const [i, a] of sets.entries())
    for (const b of sets.slice(i + 1))
      for (const id of a) expect(b.has(id)).toBe(false);
  const union = new Set([...exclusive, ...MODAL_API_IDS, ...PROTOCOL_API_IDS]);
  expect(union).toEqual(new Set(ALL_UPSTREAM_IDS));
  for (const chain of Object.values(FALLBACK_CHAINS))
    for (const id of chain) expect(union.has(id)).toBe(true);

  const forbiddenFields = new Set([
    "cookie",
    "token",
    "password",
    "csrf",
    "headers",
    "device_id",
    "key_bytes",
  ]);
  for (const t of tomatoTools.map((x) => toToolSchema(x as any)) as any[]) {
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.outputSchema.type).toBe("object");
    expect(t.outputSchema.additionalProperties).toBe(false);
    const sig =
      signature(t.inputSchema as any) +
      signature(t.outputSchema as any, t.name);
    expect(sig).not.toMatch(/(?<!")\bunknown\b(?!")/);
    expect(sig).not.toContain("{}");
    const visit = (node: any) => {
      if (!node || typeof node !== "object") return;
      for (const k of Object.keys(node.properties ?? {})) {
        expect(forbiddenFields.has(k.toLowerCase())).toBe(false);
        expect(k).toMatch(/^[a-z][a-z0-9_]*$/);
      }
      Object.values(node).forEach(visit);
    };
    visit(t.inputSchema);
    visit(t.outputSchema);
    expect(t.outputSchema.properties.freshness).toBeTruthy();
    expect(t.outputSchema.properties.source).toBeTruthy();
    if (t.name === "search_book_text") {
      expect(t.outputSchema.properties.source.enum).toEqual([
        "local_d1",
        "upstream",
      ]);
    }
    if (t.name === "search_library") {
      expect(t.outputSchema.properties.source.enum).toEqual(["local_d1"]);
    }
  }
});

it("rotates the leased public device slot on 412, 429 and 110001", async () => {
  const h = mockPorts(() => makeTrRes(200, '{"code":110001}'));
  const responses = [
    makeTrRes(412, "{}"),
    makeTrRes(429, "{}"),
    makeTrRes(200, '{"code":110001}'),
    makeTrRes(200, '{"code":"110001"}'),
  ];
  let i = 0;
  h.ports.transport = {
    async send() {
      return responses[i++]!;
    },
  };
  h.ports.getDevice = async () => ({ ...DEV, slot: 1 });
  const rotateDevice = vi.fn(async () => {});
  h.ports.rotateDevice = rotateDevice;
  const lane = makePublicLane("maicy", "none");
  for (let n = 0; n < 4; n++)
    await executeLaneCall(
      {
        apiId: "API-070",
        lane: "public",
        host: "https://api5-normal-sinfonlineb.fqnovel.com",
        path: "/p",
        sign: "maicy",
        bag: "reading724",
      },
      h.ports,
      AbortSignal.timeout(5000),
      lane,
    );
  expect(rotateDevice).toHaveBeenCalledTimes(4);
  for (let n = 1; n <= 4; n++)
    expect(rotateDevice).toHaveBeenNthCalledWith(n, "maicy", 1, "http_rate");
});

it("reads API-133 history from signed App list/v1 and falls back to Web with error codes", async () => {
  const row = { book_id: "7422707296066604094", book_name: "书", book_type: 0 };
  const appOk = mockPorts(
    (url) => {
      const u = new URL(url);
      expect(u.hostname).toBe("api5-normal-sinfonlineb.fqnovel.com");
      return makeTrRes(
        200,
        JSON.stringify({ code: 0, data: { data_list: [row], has_more: 0 } }),
      );
    },
    { userJar: { sessionid: "s" } },
  );
  const appRes = await new TomatoProtocolEngine(
    appOk.ports,
    AbortSignal.timeout(5000),
  ).usr.shelfList("history", { offset: 0 });
  expect(dig(appRes.json, "data", "data_list")).toHaveLength(1);
  expect(appOk.calls).toHaveLength(1);
  expect(appOk.calls[0]!.url).toContain(
    "/reading/bookapi/read_history/list/v1/",
  );
  expect(new URL(appOk.calls[0]!.url).searchParams.get("limit")).toBe("100");
  expect(appOk.calls[0]!.headers["x-argus"]).toBeTruthy();
  expect(appOk.calls[0]!.headers.Cookie).toContain("sessionid=");

  const fb = mockPorts(
    (url) => {
      const u = new URL(url);
      if (u.hostname === "api5-normal-sinfonlineb.fqnovel.com")
        return makeTrRes(503, '{"code":50301}');
      return makeTrRes(
        200,
        JSON.stringify({ code: 0, data: { data_list: [row], has_more: 0 } }),
      );
    },
    { userJar: { sessionid: "s" } },
  );
  const fbRes = await new TomatoProtocolEngine(
    fb.ports,
    AbortSignal.timeout(5000),
  ).usr.shelfList("history", { offset: 0 });
  const books = asArray(dig(fbRes.json, "data", "data_list"));
  expect(asRecord(books[0]).book_id).toBe(row.book_id);
  expect(fb.calls).toHaveLength(2);
  expect(new URL(fb.calls[1]!.url).hostname).toBe("fanqienovel.com");
  expect(fb.calls[1]!.headers.Origin).toBe("https://fanqienovel.com");

  const bothFail = mockPorts(
    (url) => {
      if (url.includes("api5-normal-sinfonlineb"))
        return makeTrRes(502, '{"code":7001}');
      return makeTrRes(200, '{"code":-77}');
    },
    { userJar: { sessionid: "s" } },
  );
  await expect(
    new TomatoProtocolEngine(
      bothFail.ports,
      AbortSignal.timeout(5000),
    ).usr.shelfList("history", { offset: 0 }),
  ).rejects.toMatchObject({
    code: "REQUEST_FAILED",
    opts: { httpStatus: 200, upstreamCode: -77 },
  });
  expect(bothFail.calls).toHaveLength(2);
});

it("rekeys via API-153 once when API-154 key_version differs and retries decrypt", async () => {
  const html =
    '<p idx="0">这是用于验证密钥版本自愈解密流程的足够长正文内容，包含完整的中文句子与标点符号，确保解密后结构校验通过。</p>';
  const newKey = new Uint8Array(16).fill(9);
  const iv = new Uint8Array(16).fill(4);
  const raw = new TextEncoder().encode(html);
  const pad = 16 - (raw.length % 16);
  const padded = new Uint8Array([...raw, ...new Array(pad).fill(pad)]);
  const content = b64encode(
    concatU8(iv, aesEncrypt(padded, newKey, iv, false)),
  );
  const j3Dev: RuntimeDevice = {
    ...DEV,
    version_code: "61732",
    version_name: "6.1.7.32",
    device_type: "23127PN0CC",
    keyBytes: new Uint8Array(16).fill(7),
    keyver: 1,
  };
  const refreshKey = vi.fn(async () => {
    j3Dev.keyBytes = newKey;
    j3Dev.keyver = 2;
    return { keyBytes: newKey, keyver: 2 };
  });
  j3Dev.refreshKey = refreshKey;
  const h = mockPorts((url) => {
    const p = new URL(url).pathname;
    if (p.endsWith("/reader/content/v1"))
      return makeTrRes(200, '{"code":0,"data":{"content":"short"}}');
    if (p.endsWith("/reader/full/v"))
      return makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: {
            item_id: "7777777777777777777",
            key_version: 2,
            crypt_status: 0,
            content,
            title: "T",
            author_speak: "寄语",
            annotation_descriptions: ["注释"],
          },
        }),
      );
    return makeTrRes(200, '{"code":0}');
  });
  h.ports.getDevice = async (kind) => (kind === "j3" ? j3Dev : { ...DEV });
  const ch = await new TomatoProtocolEngine(
    h.ports,
    AbortSignal.timeout(5000),
  ).pub.readChapter("7422707296066604094", "7777777777777777777");
  expect(ch.route).toBe("154");
  expect(ch).toMatchObject({
    author_speak: "寄语",
    annotation_descriptions: ["注释"],
  });
  expect(ch.parsed.plainText).not.toContain("寄语");
  expect(ch.parsed.plainText).toContain("密钥版本自愈");
  expect(refreshKey).toHaveBeenCalledTimes(1);
  const fullUrls = h.calls
    .map((c) => c.url)
    .filter((u) => u.includes("/reader/full/v"));
  expect(fullUrls).toHaveLength(2);
  expect(new URL(fullUrls[0]!).searchParams.get("keyver")).toBe("1");
  expect(new URL(fullUrls[1]!).searchParams.get("keyver")).toBe("2");
});

it("uses sort=3 for latest reviews and signed maicy primary for API-112/117", async () => {
  const h = mockPorts((url) => {
    const u = new URL(url);
    if (u.pathname.includes("/novel/commentapi/comment/list/"))
      return makeTrRes(
        200,
        '{"code":0,"data":{"data_list":[],"has_more":false}}',
      );
    if (u.hostname === "api5-normal-sinfonlineb.fqnovel.com")
      return makeTrRes(
        200,
        u.pathname.includes("bullet")
          ? '{"code":0,"data":{"comments":[],"count":0}}'
          : '{"code":0,"data":{"comment":[],"count":0}}',
      );
    return makeTrRes(200, '{"code":101015}');
  });
  const pub = new TomatoProtocolEngine(h.ports, AbortSignal.timeout(5000)).pub;
  await pub.communityRead("book_reviews", {
    book_id: "7422707296066604094",
    sort: "latest",
    limit: 5,
    offset: 0,
  });
  expect(JSON.parse(new TextDecoder().decode(h.calls[0]!.body)).sort).toBe(3);

  const b = await pub.communityRead("bullet_comments", {
    item_id: "6570539845003805197",
    limit: 10,
    offset: 0,
  });
  const c = await pub.communityRead("circle_comments", {
    book_id: "6982529841564224526",
    limit: 10,
    offset: 0,
  });
  expect(b.fallbackUsed).toBeUndefined();
  expect(c.fallbackUsed).toBeUndefined();
  expect(new URL(h.calls[1]!.url).hostname).toBe(
    "api5-normal-sinfonlineb.fqnovel.com",
  );
  expect(new URL(h.calls[2]!.url).hostname).toBe(
    "api5-normal-sinfonlineb.fqnovel.com",
  );
  expect(h.calls[1]!.headers["x-argus"]).toBeTruthy();
  expect(h.calls[2]!.headers["x-argus"]).toBeTruthy();

  const unsignedFallback = mockPorts((url) =>
    url.includes("api5-normal-sinfonlineb")
      ? makeTrRes(200, '{"code":101015}')
      : makeTrRes(
          200,
          '{"code":0,"data":{"comment":[{"comment_id":"9","text":"ok"}]}}',
        ),
  );
  const cc = await new TomatoProtocolEngine(
    unsignedFallback.ports,
    AbortSignal.timeout(5000),
  ).pub.communityRead("circle_comments", {
    book_id: "6982529841564224526",
    limit: 10,
    offset: 0,
  });
  expect(cc.fallbackUsed).toBe(true);
  expect(dig(cc.json, "data", "comment")).toHaveLength(1);
  expect(new URL(unsignedFallback.calls[1]!.url).hostname).toBe(
    "reading.snssdk.com",
  );
});

it("P1-3a: API-112/117 consecutive 429s rotate the slots of the devices that sent each request", async () => {
  for (const kind of ["bullet_comments", "circle_comments"]) {
    const devs = [0, 1].map((slot) => ({
      ...DEV,
      slot,
      device_id: `700000000000000001${slot}`,
      install_id: `800000000000000001${slot}`,
    }));
    const cooled = new Set<number>();
    const requestSlots: number[] = [];
    const rotatedPairs: [number, number][] = [];
    const ports = mockPorts((url) => {
      const did = new URL(url).searchParams.get("device_id");
      const reqSlot = devs.findIndex((d) => d.device_id === did);
      requestSlots.push(reqSlot);
      return makeTrRes(429, '{"code":0}');
    }).ports;
    ports.getDevice = async () => {
      const slot = [0, 1].find((s) => !cooled.has(s));
      if (slot === undefined)
        throw new TomatoError("RATE_LIMITED", "pool cooling", {
          retryable: true,
        });
      return devs[slot]!;
    };
    ports.rotateDevice = async (_kind, slot) => {
      rotatedPairs.push([slot, requestSlots[requestSlots.length - 1]!]);
      cooled.add(slot);
    };
    await new TomatoProtocolEngine(
      ports,
      AbortSignal.timeout(5000),
    ).pub.communityRead(kind, {
      book_id: "7422707296066604094",
      item_id: "6570539845003805197",
      limit: 10,
      offset: 0,
    });
    expect(requestSlots).toEqual([0, 1]);
    expect(rotatedPairs).toEqual([
      [0, 0],
      [1, 1],
    ]);
  }
});

it("P1-3b: API-155 decodes and refreshes with the request device, never a concurrently switched slot 1", async () => {
  const html =
    '<p idx="0">批量正文槽位一致性校验内容，槽零发出的请求必须使用槽零的密钥解密与刷新，不能被并发切换后的槽一密钥替代。</p>';
  const encryptBody = (key: Uint8Array) => {
    const iv = new Uint8Array(16).fill(6);
    const raw = new TextEncoder().encode(html);
    const pad = 16 - (raw.length % 16);
    const padded = new Uint8Array([...raw, ...new Array(pad).fill(pad)]);
    return b64encode(concatU8(iv, aesEncrypt(padded, key, iv, false)));
  };
  const dev0: RuntimeDevice = {
    ...DEV,
    slot: 0,
    device_id: "7000000000000000020",
    keyBytes: new Uint8Array(16).fill(7),
    keyver: 1,
  };
  const dev1: RuntimeDevice = {
    ...DEV,
    slot: 1,
    device_id: "7000000000000000021",
    keyBytes: new Uint8Array(16).fill(11),
    keyver: 5,
  };
  dev0.refreshKey = vi.fn(async () => {
    throw new TomatoError("RATE_LIMITED", "slot 0 cooling", {
      retryable: true,
    });
  });
  dev1.refreshKey = vi.fn(async () => ({
    keyBytes: dev1.keyBytes,
    keyver: dev1.keyver,
  }));
  const itemId = "7777777777777777777";
  let j3Gets = 0;
  const h = mockPorts(() =>
    makeTrRes(
      200,
      JSON.stringify({
        code: 0,
        data: {
          [itemId]: {
            item_id: itemId,
            code: 0,
            key_version: 5,
            crypt_status: 0,
            content: encryptBody(dev1.keyBytes),
            title: "t",
          },
        },
      }),
    ),
  );
  h.ports.getDevice = async (kind) => {
    if (kind !== "j3") return DEV;
    j3Gets++;
    return j3Gets === 1 ? dev0 : dev1;
  };
  const batch = await new TomatoProtocolEngine(
    h.ports,
    AbortSignal.timeout(5000),
  ).pub.fetchBatch155("7422707296066604094", [itemId]);
  expect(batch.items[itemId]?.text ?? "").not.toContain("批量正文槽位一致性");
  expect(j3Gets).toBe(1);
  expect(dev0.refreshKey).toHaveBeenCalledTimes(1);
  expect(dev1.refreshKey).not.toHaveBeenCalled();
  expect(h.calls).toHaveLength(1);
  expect(new URL(h.calls[0]!.url).searchParams.get("device_id")).toBe(
    dev0.device_id,
  );
});

it("P1-3c: API-154 retries the refreshed request device rather than switching decode keys", async () => {
  const html =
    '<p idx="0">单章正文密钥版本自愈后仍使用同一槽位重试并解密，确保并发设备切换不会污染当前请求密钥。</p>';
  const oldKey = new Uint8Array(16).fill(7);
  const newKey = new Uint8Array(16).fill(12);
  const encryptKey = (key: Uint8Array) => {
    const iv = new Uint8Array(16).fill(8);
    const raw = new TextEncoder().encode(html);
    const pad = 16 - (raw.length % 16);
    const padded = new Uint8Array([...raw, ...new Array(pad).fill(pad)]);
    return b64encode(concatU8(iv, aesEncrypt(padded, key, iv, false)));
  };
  const dev0: RuntimeDevice = {
    ...DEV,
    slot: 0,
    device_id: "7000000000000000030",
    version_code: "61732",
    version_name: "6.1.7.32",
    keyBytes: oldKey,
    keyver: 1,
  };
  const dev1: RuntimeDevice = {
    ...dev0,
    slot: 1,
    device_id: "7000000000000000031",
    keyBytes: new Uint8Array(16).fill(13),
    keyver: 99,
  };
  dev0.refreshKey = vi.fn(async () => {
    dev0.keyBytes = newKey;
    dev0.keyver = 2;
    return { keyBytes: newKey, keyver: 2 };
  });
  dev1.refreshKey = vi.fn(async () => {
    throw new Error("must not refresh slot 1");
  });
  let j3Gets = 0;
  const h = mockPorts((url) => {
    const p = new URL(url).pathname;
    if (p.endsWith("/reader/content/v1"))
      return makeTrRes(200, '{"code":0,"data":{"content":"short"}}');
    if (p.endsWith("/reader/full/v"))
      return makeTrRes(
        200,
        JSON.stringify({
          code: 0,
          data: {
            item_id: "7777777777777777777",
            key_version: 2,
            crypt_status: 0,
            content: encryptKey(newKey),
            title: "T",
          },
        }),
      );
    return makeTrRes(200, '{"code":0}');
  });
  h.ports.getDevice = async (kind) => {
    if (kind !== "j3") return DEV;
    j3Gets++;
    return j3Gets === 1 ? dev0 : dev1;
  };
  const ch = await new TomatoProtocolEngine(
    h.ports,
    AbortSignal.timeout(5000),
  ).pub.readChapter("7422707296066604094", "7777777777777777777");
  expect(ch.route).toBe("154");
  expect(ch.parsed.plainText).toContain("同一槽位重试");
  expect(j3Gets).toBe(1);
  expect(dev0.refreshKey).toHaveBeenCalledTimes(1);
  expect(dev1.refreshKey).not.toHaveBeenCalled();
  const fullCalls = h.calls.filter((c) => c.url.includes("/reader/full/v"));
  expect(fullCalls).toHaveLength(2);
  for (const c of fullCalls)
    expect(new URL(c.url).searchParams.get("device_id")).toBe(dev0.device_id);
  expect(
    fullCalls.map((c) => new URL(c.url).searchParams.get("keyver")),
  ).toEqual(["1", "2"]);
});
