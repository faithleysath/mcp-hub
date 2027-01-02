import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import {
  allowHost,
  exclusive,
  readSession,
  SendGate,
  WriteGuard,
} from "../../scripts/lib/alt-session";
import { observeShape, synthesize } from "../../scripts/contracts/synthesize";
import {
  variants,
  fixture,
  contractKey,
} from "../../scripts/contracts/registry";
import { DirectFetchTransport } from "../../servers/netease-music/protocol/transport";
import { empty, main } from "../../scripts/alt-probe";
import * as local from "../../scripts/lib/alt-session";
const canary = "SENSITIVE_CANARY_91";
function offline() {
  vi.stubEnv("CI", undefined);
  vi.stubEnv("GITHUB_ACTIONS", undefined);
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it.each(
  variants.filter((v) =>
    [
      "API-089",
      "API-092",
      "API-123",
      "API-130",
      "API-157",
      "playlist",
      "privatePlaylist",
      "tracks",
      "intelligence",
    ].includes(v.id),
  ),
)("synthesizes the four cases from $id structure only", (v) => {
  const { full, empty } = JSON.parse(readFileSync(fixture(v), "utf8"))[
    contractKey(v)
  ];
  expect(() => synthesize(observeShape(empty), v)).toThrow(
    "No full member evidence",
  );
  const json = synthesize(observeShape(full), v);
  expect(json).toContain("9007199254740993");
  expect(Object.keys(JSON.parse(json))).toEqual([
    "full",
    "empty",
    "rejected",
    "invalid",
  ]);
});
it("does not use playlist tags as full track evidence", () => {
  const v = variants.find((v) => v.id === "privatePlaylist")!;
  expect(() =>
    synthesize(
      observeShape({
        code: 200,
        playlist: { id: "1", trackCount: 0, trackIds: [], tags: ["x"] },
      }),
      v,
    ),
  ).toThrow("No full member evidence");
});
it("canonicalizes heterogeneous summary maps before choosing a representative", () => {
  const v = variants.find((v) => v.id === "API-092")!;
  const make = (data: unknown) => {
    const shape = observeShape({ code: 0, data });
    return JSON.stringify({ shape, json: synthesize(shape, v) });
  };
  expect(make({ 1001: { summary: "a" }, 2002: { content: "b" } })).toBe(
    make({ 9999: { summary: "a" }, 1111: { content: "b" } }),
  );
});
it("requires both write switches before reading local state", async () => {
  offline();
  for (const extra of [
    ["--mode", "write-roundtrip"],
    ["--allow-alt-write"],
    ["--mode", "unknown"],
  ])
    await expect(main(["--service", "tomato", ...extra])).rejects.toThrow(
      "precondition",
    );
});
it("refuses CI before opening a file or sending", async () => {
  const read = vi.spyOn(local, "readSession");
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error());
  for (const [env, value] of [
    ["CI", "1"],
    ["CI", "true"],
    ["GITHUB_ACTIONS", "1"],
  ] as const) {
    offline();
    vi.stubEnv(env, value);
    await expect(main(["--service", "tomato"])).rejects.toThrow("local only");
    expect(read).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(() => readSession("tomato")).toThrow("local only");
    const send = vi.fn();
    await expect(
      new SendGate("netease").send("https://music.163.com", send, vi.fn()),
    ).rejects.toThrow("local only");
    expect(send).not.toHaveBeenCalled();
    read.mockClear();
  }
  offline();
  expect(() => local.localOnly()).not.toThrow();
});
it("rejects unexpected origins even inside another recipe", async () => {
  offline();
  allowHost("tomato", "https://fanqienovel.com");
  allowHost("netease", "https://music.163.com");
  for (const host of [
    "mcp.isok.dev",
    "abc.workers.dev",
    "api.cloudflare.com",
    "evil.invalid",
    "music.163.com.evil.invalid",
    "music.163.com:8443",
  ])
    for (const service of ["netease", "tomato"] as const)
      expect(() => allowHost(service, "https://" + host)).toThrow();
  await exclusive(async () => {
    await expect(exclusive(async () => {})).rejects.toThrow("busy");
  });
});
it("accepts only private untracked regular files inside a private real directory", () => {
  offline();
  const cwd = process.cwd();
  const repo = mkdtempSync(join(tmpdir(), "alt-test-"));
  try {
    process.chdir(repo);
    execFileSync("git", ["init", "-q"]);
    const dir = ".local/alt-sessions",
      file = dir + "/tomato-session.json";
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const make = () => writeFileSync(file, "{}", { mode: 0o600 });
    make();
    expect(readSession("tomato")).toEqual({});
    for (const path of [dir, file]) {
      chmodSync(path, 0o777);
      expect(() => readSession("tomato")).toThrow();
      chmodSync(path, path === dir ? 0o700 : 0o600);
    }
    rmSync(file);
    symlinkSync("/dev/null", file);
    expect(() => readSession("tomato")).toThrow();
    rmSync(file);
    make();
    execFileSync("git", ["add", "-f", file]);
    expect(() => readSession("tomato")).toThrow();
  } finally {
    process.chdir(cwd);
    rmSync(repo, { recursive: true, force: true });
  }
});
it("blocks zero-iid shelf writes without acquiring a second lock or sending shelf traffic", async () => {
  offline();
  const exit = process.exitCode;
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const begin = vi.fn(),
    end = vi.fn();
  let report: any;
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending: () => false,
    begin,
    end,
    save(name, data) {
      if (name === "report") report = data;
    },
  });
  vi.spyOn(local, "readSession").mockReturnValue({
    jar: { sessionid: canary },
    devices: { maicy: { device_id: "11", install_id: "12" } },
  });
  let clock = 1700000000000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
  const mark = {
    book_id: "11",
    item_id: "22",
    bookmark_id: "33",
    is_public: false,
  };
  let present = false;
  let pageEnd: boolean | undefined = false;
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/search/tab/v"))
      return Response.json({
        code: 0,
        data: [{ book_id: "11", book_name: "合成" }],
      });
    if (path.endsWith("/all_items/v"))
      return Response.json({
        code: 0,
        data: { item_data_list: [{ item_id: "22", version: "v3" }] },
      });
    if (path.endsWith("/bookmark/add/")) present = true;
    if (path.endsWith("/bookmark/del/")) present = false;
    return Response.json({
      code: 0,
      data: {
        bookmark_data: present ? [mark] : [],
        del_count: 1,
        has_more: pageEnd,
      },
    });
  });
  const args = ["--service", "tomato", "--mode", "write-roundtrip"];
  try {
    await main([...args, "--plan"]);
    const plan = JSON.parse(String(stdout.mock.calls[0]![0]));
    expect(begin).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await main([...args, "--allow-alt-write"]);
    for (const id of ["API-134", "API-135"]) {
      expect(plan).toContainEqual(
        expect.objectContaining({
          id,
          policy: "blocked(zero_device_placeholder)",
        }),
      );
      expect(report.events).toContainEqual(
        expect.objectContaining({
          id,
          status: "blocked(zero_device_placeholder)",
        }),
      );
    }
    expect(report.verified).toEqual(["bookmark"]);
    for (pageEnd of [true, undefined]) {
      send.mockClear();
      await main([...args, "--allow-alt-write"]);
      expect(report.verified).toEqual([]);
      expect(report.status).not.toBe("complete");
      expect(
        send.mock.calls.some(([url]) => String(url).includes("/bookmark/add/")),
      ).toBe(false);
    }
    expect(report.cleanup_pending).toBe(0);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(
      send.mock.calls
        .map(([u]) => new URL(String(u)).pathname)
        .filter(
          (path) =>
            path.includes("bookshelf") ||
            path.includes("chase_book") ||
            path.includes("read_history"),
        ),
    ).toEqual([]);
  } finally {
    process.exitCode = exit;
  }
});
it("blocks missing or zero device context before signed and appRpc calls", async () => {
  offline();
  const saved: unknown[] = [];
  let clock = 1700000000000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending() {
      throw Error("must not touch write lock");
    },
    begin() {
      throw Error();
    },
    end() {
      throw Error();
    },
    save(_, data) {
      saved.push(data);
    },
  });
  vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
  vi.spyOn(local, "readSession").mockReturnValue({
    jar: { sessionid: canary },
    devices: { maicy: { device_id: "0", install_id: "1" } },
  });
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      code: 0,
      data: { cell_view: { cell_data: [] }, has_more: false, next_offset: 0 },
    }),
  );
  await main(["--service", "tomato"]);
  expect(send.mock.calls.map(([u]) => new URL(String(u)).pathname)).toEqual([
    "/reading/ugc/feed/cell_data/v",
  ]);
  expect(JSON.stringify(saved)).toContain("blocked(missing_device_context)");
});
it("classifies API-170 null/empty, API-177 null, and API-126 folder_count=0 as live_empty_only while rejecting missing API-170 data_list", async () => {
  offline();
  const exit = process.exitCode;
  for (const mode of ["null", "empty", "missing"] as const) {
    let clock = 1700000000000;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    let report: any;
    vi.spyOn(local, "capture").mockReturnValue({
      run: "offline",
      pending: () => false,
      begin() {
        throw Error("unexpected write");
      },
      end() {},
      save(name, data) {
        if (name === "report") report = data;
      },
    });
    vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
    vi.spyOn(local, "readSession").mockReturnValue({
      jar: { sessionid: canary },
      devices: { maicy: { device_id: "11", install_id: "12" } },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/search/tab/v"))
        return Response.json({
          code: 0,
          data: [{ book_id: "11", book_name: "合成" }],
        });
      if (path.endsWith("/bookapi/detail/v"))
        return Response.json({ code: 0, data: { book_name: "合成" } });
      if (path.endsWith("/all_items/v"))
        return Response.json({
          code: 0,
          data: { item_data_list: [{ item_id: "22" }] },
        });
      if (path.endsWith("/all_infos/v"))
        return Response.json({
          code: 0,
          data: [{ item_id: "22", version: "v3" }],
        });
      if (path.endsWith("/item_summary/mget/v"))
        return Response.json({ code: 0, data: [] });
      if (path.endsWith("/excerpt/list/v"))
        return Response.json({ code: 0, data: { excerpt_data: [] } });
      if (path.endsWith("/chase_book/list/v1/"))
        return Response.json({
          code: 0,
          data:
            mode === "missing"
              ? {}
              : { data_list: mode === "null" ? null : [] },
        });
      if (path.endsWith("/novel_comment/topic/v1/"))
        return Response.json({ code: 0, data: { comment: null } });
      if (path.endsWith("/bookshelf_folder/list/v1/"))
        return Response.json({ code: 0, data: { folder_count: 0 } });
      if (path === "/api/bookshelf/multidetail")
        return Response.json({
          code: 0,
          data: { detail_list: [{ book_id: "11", book_name: "合成" }] },
        });
      if (path === "/reading/bookapi/bookshelf/list/v1/")
        return Response.json({ code: 0, data: {} });
      if (path.endsWith("/bookmall/tab/v"))
        return Response.json({
          code: 0,
          data: {
            tab_item: [
              {
                tab_type: 2,
                title: "频道",
                cell_data: [{ cell_id: "11", title: "榜单" }],
              },
            ],
          },
        });
      const spec = variants.find(
        (v) =>
          v.path?.replace(/\/:\w+/g, "/:id") ===
          path.replace(/\/\d+(?=\/)/g, "/:id"),
      );
      if (!spec) throw Error("unmodeled mock route " + path);
      const samples = JSON.parse(readFileSync(fixture(spec), "utf8"))[
        contractKey(spec)
      ];
      return Response.json(
        spec.id === "API-116" ? samples.full : (samples.empty ?? samples.full),
      );
    });
    try {
      await main(["--service", "tomato"]);
      const ev = (id: string) => report.events.find((e: any) => e.id === id);
      if (mode === "missing") {
        expect(ev("API-170").issue).toContain("WIRE_DRIFT");
        expect(ev("API-133")).toBeUndefined();
      } else {
        expect(ev("API-170").status).toBe("live_empty_only");
        expect(ev("API-177").status).toBe("live_empty_only");
        expect(ev("API-126").status).toBe("live_empty_only");
        expect(ev("API-133")).toBeDefined();
        expect(ev("API-123").issue).toContain("WIRE_DRIFT");
      }
    } finally {
      process.exitCode = exit;
      vi.restoreAllMocks();
    }
  }
});
it("refuses --init-tomato-device in CI, on invalid flags, and never registers when omitted", async () => {
  offline();
  const writeDev = vi.spyOn(local, "writeTomatoDevice");
  const readDev = vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
  const readSess = vi.spyOn(local, "readSession").mockReturnValue({ jar: {} });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending: () => false,
    begin() {},
    end() {},
    save() {},
  });
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      code: 0,
      data: { cell_view: { cell_data: [] }, has_more: false, next_offset: 0 },
    }),
  );
  for (const args of [
    ["--service", "netease", "--init-tomato-device"],
    ["--service", "tomato", "--mode", "write-roundtrip", "--allow-alt-write", "--init-tomato-device"],
    ["--service", "tomato", "--allow-alt-write", "--init-tomato-device"],
  ])
    await expect(main(args)).rejects.toThrow("precondition");
  vi.stubEnv("CI", "1");
  await expect(
    main(["--service", "tomato", "--init-tomato-device"]),
  ).rejects.toThrow("local only");
  expect(readSess).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  offline();
  await main(["--service", "tomato"]);
  expect(
    fetch.mock.calls.some(([u]) => String(u).includes("device_register")),
  ).toBe(false);
  expect(writeDev).not.toHaveBeenCalled();
  expect(readDev).toHaveBeenCalled();
});
it("registers maicy and j3 once via --init-tomato-device without leaking secrets or retrying on risk codes", async () => {
  offline();
  const exit = process.exitCode;
  let clock = 1700000000000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
  const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  let stored: unknown;
  vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
  const writeDev = vi
    .spyOn(local, "writeTomatoDevice")
    .mockImplementation((data) => {
      stored = data;
      return "/tmp/alt-capture/tomato-device.json";
    });
  vi.spyOn(local, "readSession").mockReturnValue({
    jar: { sessionid: canary },
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending: () => false,
    begin() {},
    end() {},
    save() {},
  });
  const keyB64 = Buffer.alloc(16, 7).toString("base64");
  const { aesEncrypt, pkcs7Pad, concatU8, b64encode, randomBytesU8 } =
    await import("../../servers/tomato-novel/protocol/crypto");
  const { REGISTER_KEY_MASTER } =
    await import("../../servers/tomato-novel/protocol/device");
  const encryptKey = (hexMaster?: string) => {
    const iv = randomBytesU8(16);
    const plain = hexMaster
      ? Buffer.alloc(16, 7)
      : pkcs7Pad(Buffer.alloc(16, 7), 16);
    const ct = aesEncrypt(
      plain,
      hexMaster ?? REGISTER_KEY_MASTER,
      iv,
      Boolean(hexMaster),
    );
    return b64encode(concatU8(iv, ct));
  };
  let regCount = 0;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const u = new URL(String(url));
    if (u.pathname.includes("/device_register/")) {
      regCount++;
      return Response.json({
        device_id_str: String(100000000 + regCount),
        install_id_str: String(200000000 + regCount),
      });
    }
    if (u.pathname.includes("/crypt/registerkey")) {
      const isJ3 = u.hostname.includes("api5-normal-sinfonlinea");
      return Response.json({
        code: 0,
        data: {
          key: encryptKey(
            isJ3 ? "ac25c67ddd8f38c1b37a2348828e222e" : undefined,
          ),
          keyver: regCount,
        },
      });
    }
    if (u.pathname.includes("app_alert_check") || u.pathname.includes("privilege"))
      return Response.json({ code: 0 });
    return Response.json({
      code: 0,
      data: { cell_view: { cell_data: [] }, has_more: false, next_offset: 0 },
    });
  });
  // Abort readonly after API-086 by returning invalid shape on API-102/API-070
  try {
    await main(["--service", "tomato", "--init-tomato-device"]);
    expect(regCount).toBe(2);
    expect(writeDev).toHaveBeenCalledTimes(1);
    const devDoc = stored as {
      version: number;
      devices: Record<string, { device_id: string; install_id: string; key_b64: string }>;
    };
    expect(devDoc.version).toBe(1);
    expect(devDoc.devices.maicy?.device_id).toBe("100000001");
    expect(devDoc.devices.j3?.device_id).toBe("100000002");
    expect(devDoc.devices.maicy?.key_b64).toBe(keyB64);
    expect(devDoc.devices.j3?.key_b64).toBe(keyB64);
    const cliText = JSON.stringify([out.mock.calls, err.mock.calls]);
    for (const secret of [canary, keyB64, "100000001", "100000002"])
      expect(cliText).not.toContain(secret);
    // Risk code 110001 / 429 aborts device init without retry or persisting partial device file.
    writeDev.mockClear();
    fetch.mockReset();
    let riskCalls = 0;
    fetch.mockImplementation(async () => {
      riskCalls++;
      return new Response(JSON.stringify({ code: 110001 }), { status: 429 });
    });
    await expect(
      main(["--service", "tomato", "--init-tomato-device"]),
    ).rejects.toThrow();
    expect(riskCalls).toBe(1);
    expect(writeDev).not.toHaveBeenCalled();
  } finally {
    process.exitCode = exit;
  }
});
it("enforces 0600 regular file inside 0700 dir when reading tomato device file", () => {
  offline();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "alt-dev-")));
  try {
    const sub = join(dir, "alt-capture");
    mkdirSync(sub, { mode: 0o700 });
    const file = join(sub, "tomato-device.json");
    expect(local.readTomatoDevice(file)).toBeUndefined();
    writeFileSync(file, '{"version":1}', { mode: 0o600 });
    expect(local.readTomatoDevice(file)).toEqual({ version: 1 });
    chmodSync(file, 0o644);
    expect(() => local.readTomatoDevice(file)).toThrow();
    chmodSync(file, 0o600);
    chmodSync(sub, 0o755);
    expect(() => local.readTomatoDevice(file)).toThrow();
    chmodSync(sub, 0o700);
    rmSync(file);
    symlinkSync("/dev/null", file);
    expect(() => local.readTomatoDevice(file)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it.each(["empty", "full"] as const)(
  "classifies %s nested rank and story cells and keeps CLI output independent of private values",
  async (scenario) => {
    offline();
    const exit = process.exitCode;
    const saved: unknown[] = [];
    let events: unknown;
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
      run: "offline",
      pending: () => false,
      begin() {
        throw Error("unexpected write");
      },
      end() {},
      save(name, data) {
        saved.push([name, data]);
        if (name === "report") events = (data as { events: unknown }).events;
      },
    });
    const read = vi.spyOn(local, "readSession");
    const fetch = vi.spyOn(globalThis, "fetch");
    async function drive(value: string) {
      saved.length = 0;
      out.mockClear();
      err.mockClear();
      read.mockReturnValue({
        jar: { sessionid: value },
        devices: { maicy: { device_id: "11", install_id: "12" } },
      });
      fetch.mockClear();
      fetch.mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/search/tab/v"))
          return Response.json({
            code: 0,
            data: [{ book_id: "11", book_name: value }],
          });
        if (path.endsWith("/bookapi/detail/v"))
          return Response.json({ code: 0, data: { book_name: value } });
        if (path.endsWith("/all_items/v"))
          return Response.json({
            code: 0,
            data: { item_data_list: [{ item_id: "22" }] },
          });
        if (path.endsWith("/all_infos/v"))
          return Response.json({
            code: 0,
            data: [{ item_id: "22", version: "v3" }],
          });
        if (path.endsWith("/item_summary/mget/v"))
          return Response.json({ code: 0, data: [] });
        if (path.endsWith("/excerpt/list/v"))
          return Response.json({ code: 0, data: { excerpt_data: [] } });
        if (path === "/api/bookshelf/multidetail")
          return Response.json({
            code: 0,
            data: { detail_list: [{ book_id: "11", book_name: value }] },
          });
        if (path === "/reading/bookapi/bookshelf/list/v1/")
          return Response.json({
            code: 0,
            data: { [value]: value },
            message: value,
          });
        if (path.endsWith("/bookmall/tab/v"))
          return Response.json({
            code: 0,
            data: {
              tab_item: [
                {
                  tab_type: 2,
                  title: "频道",
                  cell_data: [{ cell_id: "11", title: "榜单" }],
                },
              ],
            },
          });
        const spec = variants.find(
          (v) =>
            v.path?.replace(/\/:\w+/g, "/:id") ===
            path.replace(/\/\d+(?=\/)/g, "/:id"),
        );
        if (!spec) throw Error("unmodeled mock route");
        const samples = JSON.parse(readFileSync(fixture(spec), "utf8"))[
          contractKey(spec)
        ];
        if (spec.id === "API-085" || spec.id === "API-086") {
          const sample = samples[scenario];
          sample.data.unrelated = [1];
          return Response.json(sample);
        }
        return Response.json({
          ...(samples.empty ?? samples.full),
          message: value,
        });
      });
      vi.spyOn(Date, "now").mockImplementation(() => {
        clock += 2000;
        return clock;
      });
      let clock = 1700000000000;
      await main(["--service", "tomato"]);
      const paths = fetch.mock.calls.map(([u]) => new URL(String(u)).pathname);
      for (const id of ["API-085", "API-086"])
        expect(events).toContainEqual(
          expect.objectContaining({
            id,
            status: scenario === "empty" ? "live_empty_only" : "live_captured",
          }),
        );
      expect(paths[0]).toBe("/reading/ugc/feed/cell_data/v");
      expect(paths.some((p) => p.includes("/highlight/"))).toBe(false);
      expect(JSON.stringify(saved)).toContain("blocked(fallback_not_taken)");
      const urge = fetch.mock.calls.find(([u]) =>
        String(u).includes("/urge_update/"),
      )!;
      expect(new URL(String(urge[0])).searchParams.get("item_id")).toBe("22");
      const counts = fetch.mock.calls.find(([u]) =>
        String(u).includes("/idea/list/22/"),
      )!;
      expect(
        JSON.parse(new TextDecoder().decode(counts[1]?.body as Uint8Array)),
      ).toMatchObject({ item_version: "v3", item_id: "22" });
      expect(paths.at(-1)).toBe("/reading/bookapi/bookshelf/list/v1/");
      expect(paths.filter((p) => p === paths.at(-1))).toHaveLength(1);
      return JSON.stringify([saved, out.mock.calls, err.mock.calls]);
    }
    try {
      const first = await drive(canary);
      expect(first).not.toContain(canary);
      expect(first).toContain("WIRE_DRIFT");
      expect(first).toBe(await drive("another_private_value"));
      expect(fetch.mock.calls.length).toBeGreaterThan(1);
    } finally {
      process.exitCode = exit;
    }
  },
);
it.each([
  [{ code: 200, reason: 8821 }, false],
  [{ code: 200, body: { code: 999 } }, false],
  [{ code: 200, body: { code: 502, message: "歌曲已存在" } }, true],
  [
    { code: 200, body: { code: 502, message: "歌曲已存在", reason: 8821 } },
    false,
  ],
] as const)(
  "limits cleanup after a protocol refusal %j",
  async (data, allowed) => {
    offline();
    const exit = process.exitCode;
    let locked = false;
    let clock = 1700000000000;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
    const events: string[] = [];
    let report: any;
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
      run: "offline",
      pending: () => locked,
      begin() {
        locked = true;
      },
      end() {
        locked = false;
      },
      save(name, value) {
        if (name === "report") report = value;
      },
    });
    vi.spyOn(local, "readSession").mockReturnValue({
      account_id: "1",
      credentials: { MUSIC_U: "synthetic" },
      device: { deviceId: "test", sDeviceId: "test" },
    });
    const random = vi
      .spyOn(crypto, "randomUUID")
      .mockReturnValue("11111111-1111-1111-1111-111111111111");
    vi.spyOn(DirectFetchTransport.prototype, "send").mockImplementation(
      async (req) => {
        const id = req.endpoint;
        events.push(id);
        const name = "私密验证-11111111";
        const playlist = {
          id: 2,
          userId: 1,
          privacy: 10,
          trackCount: 0,
          trackIds: [],
          name: events.includes("rename") ? name + "-2" : name,
          description: name,
          tags: ["华语"],
        };
        const reply =
          id === "editTracks"
            ? data
            : id === "library"
              ? {
                  code: 200,
                  more: false,
                  playlist: [
                    { specialType: 5, userId: 1, id: 3, name: "合成", trackCount: 0 },
                  ],
                }
              : { code: 200, profile: { userId: 1, nickname: "合成" }, playlist };
        return { data: reply, cookies: [] };
      },
    );
    try {
      await main([
        "--service",
        "netease",
        "--mode",
        "write-roundtrip",
        "--allow-alt-write",
      ]);
      expect(events).toEqual([
        "myProfile",
        "library",
        "create",
        "privatePlaylist",
        "rename",
        "description",
        "tags",
        "privatePlaylist",
        "editTracks",
        ...(allowed ? ["removePlaylist", "library"] : []),
      ]);
      expect(locked).toBe(!allowed);
      expect(report.cleanup_pending).toBe(Number(!allowed));
      expect(report.events.find((e: any) => e.id === "editTracks").status).toBe(
        "refused",
      );
      expect(process.exitCode).toBe(1);
    } finally {
      random.mockRestore();
      process.exitCode = exit;
    }
  },
);
it("trips before a caught failure can issue fallback traffic", async () => {
  offline();
  for (const code of [
    103006, 301, -460, -462, 250, 405, 412, 429, 110001, 999,
  ]) {
    const gate = new SendGate("netease");
    const send = vi.fn(async () => ({ code }));
    const run = () =>
      gate.send("https://music.163.com", send, (data) => ({
        status: 200,
        data,
      }));
    await expect(run().catch(run)).rejects.toThrow("circuit_broken");
    expect(send).toHaveBeenCalledTimes(1);
  }
});
it("reverses owned writes and latches unknown outcomes", async () => {
  const order: string[] = [];
  const guard = new WriteGuard({ begin() {}, end() {} });
  const step = (name: string) => async () => {
    order.push(name);
  };
  const spec = {
    initial: step("initial"),
    create: async () => {
      order.push("create");
      return "1";
    },
    owned: step("owned"),
    exercise: async (_: string, defer: (undo: () => Promise<void>) => void) => {
      defer(step("undo"));
    },
    remove: step("remove"),
    verify: step("verify"),
  };
  const prior = new WriteGuard({ begin() {}, end() {}, pending: () => true });
  await expect(prior.withOwnedResource(spec)).rejects.toThrow(
    "cleanup_pending",
  );
  expect(order).toHaveLength(0);
  await guard.withOwnedResource(spec);
  expect(order).toEqual([
    "initial",
    "create",
    "owned",
    "undo",
    "remove",
    "verify",
  ]);
  await expect(
    guard.withOwnedResource({
      ...spec,
      remove: async () => {
        throw Error(canary);
      },
    }),
  ).rejects.toThrow("cleanup_pending");
  await expect(guard.withOwnedResource(spec)).rejects.toThrow(
    "cleanup_pending",
  );
  expect(order.filter((x) => x === "create")).toHaveLength(2);
});
it("does not carry private values or dynamic keys into shapes, errors or fixtures", async () => {
  offline();
  const stdout = vi.spyOn(process.stdout, "write"),
    stderr = vi.spyOn(process.stderr, "write");
  const v = variants.find((v) => v.id === "API-089")!;
  const run = (s: string) => {
    const shape = observeShape({
      code: 0,
      data: {
        item_data_list: [
          { item_id: s, title: s, author: null, modify_time: 100 },
          { item_id: s },
          { item_id: s },
        ],
        [s]: s,
      },
    });
    return JSON.stringify({ shape, fixture: synthesize(shape, v) });
  };
  const result = run(canary);
  expect(result).toBe(run("another_private_value"));
  expect(result).toContain("9007199254740993");
  expect(result).toContain("1700000000");
  expect(result).not.toContain(canary);
  expect(() => synthesize(observeShape({ code: 0 }), v)).toThrow(
    "Fixture validation",
  );
  const error = await new SendGate("tomato")
    .send(
      "https://fanqienovel.com",
      async () => {
        throw Error(canary);
      },
      vi.fn(),
    )
    .catch(String);
  expect(
    JSON.stringify([error, stdout.mock.calls, stderr.mock.calls]),
  ).not.toContain(canary);
});
it("allows only the official Android host for NetEase without widening origin checks", () => {
  offline();
  allowHost("netease", "https://interface.music.163.com");
  for (const url of [
    "http://interface.music.163.com",
    "https://interface.music.163.com:8443",
    "https://interface.music.163.com.evil.invalid",
    "https://interface3.music.163.com",
  ])
    expect(() => allowHost("netease", url)).toThrow();
});
it("sends complete API-168 entry fields and a non-delisted default NetEase track ID", async () => {
  offline();
  const exit = process.exitCode;
  let clock = 1700000000000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending: () => false,
    begin() {},
    end() {},
    save() {},
  });
  vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
  vi.spyOn(local, "readSession").mockReturnValue({
    jar: { sessionid: canary },
    devices: { maicy: { device_id: "11", install_id: "12" } },
  });
  let addBody: Record<string, unknown> | undefined;
  let present = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/search/tab/v"))
      return Response.json({
        code: 0,
        data: [{ book_id: "11", book_name: "合成" }],
      });
    if (path.endsWith("/all_items/v"))
      return Response.json({
        code: 0,
        data: { item_data_list: [{ item_id: "22", version: "v3" }] },
      });
    if (path.endsWith("/bookmark/add/")) {
      addBody = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
      present = true;
    }
    if (path.endsWith("/bookmark/del/")) present = false;
    return Response.json({
      code: 0,
      data: {
        bookmark_data: present
          ? [{ book_id: "11", item_id: "22", bookmark_id: "33", is_public: false }]
          : [],
        del_count: 1,
        has_more: false,
      },
    });
  });
  try {
    await main(["--service", "tomato", "--mode", "write-roundtrip", "--allow-alt-write"]);
    const entry = (addBody?.bookmark_data as Record<string, unknown>[])[0]!;
    expect(typeof entry.para_content).toBe("string");
    expect((entry.para_content as string).length).toBeGreaterThan(0);
    const len = Array.from(entry.para_content as string).length;
    expect(entry.line_pos).toMatchObject({
      start_para_index: 0,
      end_para_index: 0,
      start_word_pos: 0,
      end_word_pos: len,
    });
    expect(entry.position_info_v2).toEqual({
      start_container_index: 0,
      start_element_index: 0,
      start_element_offset: 0,
      end_container_index: 0,
      end_element_index: 0,
      end_element_offset: len,
      order_info_v2: { start_element_order: 1, end_element_order: 1 },
    });

    vi.restoreAllMocks();
    clock = 1700000000000;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(local, "capture").mockReturnValue({
      run: "offline",
      pending: () => false,
      begin() {},
      end() {},
      save() {},
    });
    vi.spyOn(local, "readSession").mockReturnValue({
      account_id: "1",
      credentials: { MUSIC_U: "synthetic" },
      device: { deviceId: "test", sDeviceId: "test" },
    });
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "22222222-2222-2222-2222-222222222222",
    );
    const { createDecipheriv } = await import("node:crypto");
    const editTrackPayloads: Record<string, unknown>[] = [];
    let storedTracks: string[] = [];
    const name = "私密验证-22222222";
    const events: string[] = [];
    vi.spyOn(DirectFetchTransport.prototype, "send").mockImplementation(
      async (req) => {
        events.push(req.endpoint);
        if (req.endpoint === "editTracks") {
          const enc = new URLSearchParams(req.body).get("params")!;
          const dec = createDecipheriv(
            "aes-128-ecb",
            Buffer.from("e82ckenh8dichen8"),
            null,
          );
          const plain = Buffer.concat([
            dec.update(Buffer.from(enc, "hex")),
            dec.final(),
          ]).toString("utf8");
          const payload = JSON.parse(plain.split("-36cd479b6b5-")[1]!);
          editTrackPayloads.push(payload);
          const ids = JSON.parse(String(payload.trackIds)) as string[];
          storedTracks = payload.op === "add" ? ids : [];
        }
        const playlist = {
          id: 2,
          userId: 1,
          privacy: 10,
          trackCount: storedTracks.length,
          trackIds: storedTracks.map((id) => ({ id })),
          name: events.includes("rename") ? name + "-2" : name,
          description: name,
          tags: ["华语"],
        };
        if (req.endpoint === "library")
          return {
            data: {
              code: 200,
              more: false,
              playlist: [
                { specialType: 5, userId: 1, id: 3, name: "合成", trackCount: 0 },
              ],
            },
            cookies: [],
          };
        return {
          data: {
            code: 200,
            profile: { userId: 1, nickname: "合成" },
            playlist,
          },
          cookies: [],
        };
      },
    );
    await main([
      "--service",
      "netease",
      "--mode",
      "write-roundtrip",
      "--allow-alt-write",
    ]);
    expect(editTrackPayloads.map((p) => p.op)).toEqual(["add", "del"]);
    for (const payload of editTrackPayloads) {
      expect(String(payload.trackIds)).toBe('["522749811"]');
      expect(String(payload.trackIds)).not.toContain("186016");
    }
  } finally {
    process.exitCode = exit;
  }
});
it("classifies API-109 empty comment states and API-088 book details accurately", async () => {
  offline();
  expect(empty("API-109", { code: 0, data: { comment: [], unrelated: [1] } })).toBe(true);
  expect(empty("API-109", { code: 0, data: { comment: { items: [] }, unrelated: [1] } })).toBe(true);
  expect(empty("API-109", { code: 0, data: { comment: [{ comment_id: "1", text: "合成" }] } })).toBe(false);
  expect(empty("API-109", { code: 0, data: { comment: { items: [{ comment_id: "1" }] } } })).toBe(false);
  expect(empty("API-088", { code: 0, data: { book_name: "合成标题", tags: [] } })).toBe(false);
  expect(empty("API-088", { code: 0, data: { book_name: "" } })).toBe(true);
  expect(empty("API-088", { code: 0, data: {} })).toBe(true);

  const exit = process.exitCode;
  let clock = 1700000000000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000));
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  let report: any;
  vi.spyOn(local, "capture").mockReturnValue({
    run: "offline",
    pending: () => false,
    begin() {
      throw Error("unexpected write");
    },
    end() {},
    save(name, data) {
      if (name === "report") report = data;
    },
  });
  vi.spyOn(local, "readTomatoDevice").mockReturnValue(undefined);
  vi.spyOn(local, "readSession").mockReturnValue({
    jar: { sessionid: canary },
    devices: { maicy: { device_id: "11", install_id: "12" } },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/search/tab/v"))
      return Response.json({
        code: 0,
        data: [{ book_id: "11", book_name: "合成" }],
      });
    if (path.endsWith("/bookapi/detail/v"))
      return Response.json({ code: 0, data: { book_name: "合成", tags: [] } });
    if (path.endsWith("/all_items/v"))
      return Response.json({
        code: 0,
        data: { item_data_list: [{ item_id: "22" }] },
      });
    if (path.endsWith("/novel_comment/item/v2/"))
      return Response.json({ code: 0, data: { comment: [], unrelated: [1] } });
    if (path.endsWith("/all_infos/v"))
      return Response.json({
        code: 0,
        data: [{ item_id: "22", version: "v3" }],
      });
    if (path.endsWith("/item_summary/mget/v"))
      return Response.json({ code: 0, data: [] });
    if (path.endsWith("/excerpt/list/v"))
      return Response.json({ code: 0, data: { excerpt_data: [] } });
    if (path === "/api/bookshelf/multidetail")
      return Response.json({
        code: 0,
        data: { detail_list: [{ book_id: "11", book_name: "合成" }] },
      });
    if (path === "/reading/bookapi/bookshelf/list/v1/")
      return Response.json({ code: 0, data: { book_shelf_info_all: [] } });
    if (path.endsWith("/bookmall/tab/v"))
      return Response.json({
        code: 0,
        data: {
          tab_item: [
            {
              tab_type: 2,
              title: "频道",
              cell_data: [{ cell_id: "11", title: "榜单" }],
            },
          ],
        },
      });
    const spec = variants.find(
      (v) =>
        v.path?.replace(/\/:\w+/g, "/:id") ===
        path.replace(/\/\d+(?=\/)/g, "/:id"),
    );
    if (!spec) throw Error("unmodeled mock route " + path);
    const samples = JSON.parse(readFileSync(fixture(spec), "utf8"))[
      contractKey(spec)
    ];
    return Response.json(samples.empty ?? samples.full);
  });
  try {
    await main(["--service", "tomato"]);
    const ev = (id: string) => report.events.find((e: any) => e.id === id);
    expect(ev("API-088").status).toBe("live_captured");
    expect(ev("API-109").status).toBe("live_empty_only");
  } finally {
    process.exitCode = exit;
  }
});
