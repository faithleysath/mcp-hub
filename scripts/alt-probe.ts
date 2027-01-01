import {
  parseCategories,
  parseMallChannels,
  parseSearchBooks,
  parseComments,
  parseTopics,
  parseParaCounts,
} from "../servers/tomato-novel/tools/parsers";
import { musicReads } from "./contracts/music-reads";
import { parseArgs } from "node:util";
import { z } from "zod";
import { variants, type Service, type Variant } from "./contracts/registry";
import { observeShape, knownField } from "./contracts/synthesize";
import {
  capture,
  exclusive,
  localOnly,
  readSession,
  SendGate,
  WriteGuard,
} from "./lib/alt-session";
import { TomatoProtocolEngine } from "../servers/tomato-novel/protocol/engine";
import { DirectHttpTransport } from "../servers/tomato-novel/protocol/transport";
import {
  makeDeviceProfile,
  type RuntimeDevice,
} from "../servers/tomato-novel/protocol/device";
import {
  decodeShelf,
  decodeDetails,
} from "../servers/tomato-novel/protocol/contracts";
import { asRecord as obj } from "../servers/tomato-novel/protocol/json";
import { DirectFetchTransport } from "../servers/netease-music/protocol/transport";
import {
  createProtocol,
  credentials,
} from "../servers/netease-music/protocol/lanes";
import {
  endpoints,
  type Endpoint,
  type Input,
  type BusinessEndpoint,
} from "../servers/netease-music/protocol/endpoints";
import { thread } from "../servers/netease-music/tools/common";
import { channels, playlistTags } from "../servers/netease-music/constants";

function requireOk(value: unknown): asserts value {
  if (!value) throw Error("precondition");
}
function decimal(value: unknown) {
  requireOk(
    (typeof value === "string" || Number.isSafeInteger(value)) &&
      /^[1-9]\d{0,23}$/.test(String(value)),
  );
  return String(value);
}
function list(value: unknown) {
  requireOk(Array.isArray(value));
  return value.map(obj);
}
function target(value: unknown) {
  return (typeof value === "string" || Number.isSafeInteger(value)) &&
    /^[1-9]\d{0,23}$/.test(String(value))
    ? String(value)
    : "";
}
function first(rows: unknown) {
  return obj(Array.isArray(rows) ? rows[0] : undefined);
}
const page = { offset: 0, limit: 5 };
const song = "186016";
const blockedShelf = ["API-134", "API-135"] as const;
const zeroDevice = new Set<string>([...blockedShelf, "API-144"]);
const writeSets = {
  tomato: ["API-168", "API-169"],
  netease: [
    "create",
    "rename",
    "description",
    "tags",
    "editTracks",
    "removePlaylist",
  ],
} as const;
const writes = new Set<string>([...writeSets.tomato, ...writeSets.netease]);
function listOrEmpty(value: unknown) {
  return value == null || (Array.isArray(value) && value.length === 0);
}
function empty(id: string, data: unknown) {
  const d = obj(data);
  if (id === "API-085" || id === "API-086")
    return list(obj(obj(d.data).cell_view).cell_data).length === 0;
  if (id === "API-115")
    return listOrEmpty(obj(d.data).excerpt_data ?? obj(d.data).list);
  const payload = Object.hasOwn(d, "data")
    ? d.data
    : (d.playlist ?? d.songs ?? d);
  if (Array.isArray(obj(payload).trackIds))
    return list(obj(payload).trackIds).length === 0;
  const arrays = Array.isArray(payload)
    ? [payload]
    : Object.values(obj(payload)).filter(Array.isArray);
  return (
    (arrays.length > 0 && arrays.every((a) => !a.length)) ||
    payload === null ||
    (typeof payload === "object" && !Object.keys(payload).length)
  );
}
type EventRecord = {
  id: string;
  variant: string;
  lane: string;
  status: string;
  file?: string;
  issue?: string;
};
class Recorder {
  readonly gate: SendGate;
  readonly guard: WriteGuard;
  readonly events: EventRecord[] = [];
  readonly verified: string[] = [];
  blocked(id: string, reason: string) {
    const { variant, lane } = lookup(this.service, id);
    this.events.push({ id, lane, variant, status: "blocked(" + reason + ")" });
  }
  constructor(
    readonly service: Service,
    readonly output: ReturnType<typeof capture>,
    readonly write: boolean,
  ) {
    this.gate = new SendGate(service);
    this.guard = new WriteGuard(
      write
        ? output
        : {
            begin() {
              throw Error("readonly");
            },
            end() {
              throw Error("readonly");
            },
          },
    );
  }
  async record<T>(
    v: Variant,
    url: string,
    send: () => Promise<T>,
    inspect: (reply: T) => { status: number; data: unknown },
  ) {
    const event: EventRecord = {
      id: v.id,
      variant: v.variant,
      lane: v.lane,
      status: "circuit_broken",
    };
    if (this.gate.stopped && v.id !== "removePlaylist" && v.id !== "library")
      throw Error("circuit_broken");
    this.events.push(event);
    try {
      requireOk(
        v.service === this.service &&
          (v.effect === "read" ||
            (this.write && this.guard.pending && writes.has(v.id))),
      );
      const reply =
        v.service === "netease"
          ? await send()
          : await this.gate.send(url, send, inspect);
      const data = inspect(reply).data;
      const file = String(this.events.length) + "-" + v.id + "-" + v.variant;
      this.output.save(file, observeShape(data));
      event.file = file + ".json";
      const parsed = v.wire?.safeParse(data);
      if (parsed && !parsed.success) {
        event.issue =
          "WIRE_DRIFT " +
          parsed.error.issues
            .slice(0, 5)
            .map(
              (issue) =>
                issue.path.map(knownField).join(".") + " " + issue.code,
            )
            .join(", ");
        throw Error("wire");
      }
      event.status =
        v.effect === "read" && empty(v.id, data)
          ? "live_empty_only"
          : v.reason === "non_vip_only"
            ? "live_non_vip_tier"
            : "live_captured";
      return reply;
    } catch (e) {
      this.gate.stopped = true;
      if (e instanceof Error && e.message === "refused")
        event.status = "refused";
      throw Error("stopped");
    }
  }
}
function lookup(service: Service, id: string) {
  const v = variants.find((x) => x.service === service && x.id === id);
  requireOk(v);
  return v;
}
function tomato(rec?: Recorder, raw?: unknown) {
  const signal = new AbortController().signal;
  const direct = new DirectHttpTransport();
  const session = rec
    ? z.object({ jar: z.record(z.string(), z.string()) }).parse(raw)
    : undefined;
  const devices = new Map<string, RuntimeDevice>();
  for (const kind of ["maicy", "j3"]) {
    const fields = obj(obj(obj(raw).devices)[kind]);
    const device_id = target(fields.device_id),
      install_id = target(fields.install_id);
    if (device_id && install_id)
      devices.set(kind, {
        ...makeDeviceProfile(),
        device_id,
        install_id,
        keyBytes: new Uint8Array(),
        keyver: 0,
      });
  }
  // The production lane asks for a profile even on unsigned routes with no device parameters.
  const unsigned = {
    ...makeDeviceProfile(),
    get device_id(): string {
      throw Error("missing_device_context");
    },
    install_id: "",
    keyBytes: new Uint8Array(),
    keyver: 0,
  };
  const deviceFree = new Set(["API-086", "API-130", "API-140"]);
  const kindFor = (id: string) => (id === "API-165" ? "j3" : "maicy");
  let skippedFallback = false;
  let current: Variant | undefined;
  const { pub, usr } = new TomatoProtocolEngine(
    {
      getDevice: async (kind) => {
        const device = devices.get(kind);
        if (device) return device;
        requireOk(current && deviceFree.has(current.id));
        return unsigned;
      },
      getUserSession: async () =>
        session ? { jar: session.jar, epoch: 1, status: "active" } : null,
      transport: {
        async send(req) {
          if (
            rec &&
            !current &&
            rec.events.at(-1)?.id === "API-115" &&
            rec.events.at(-1)?.status === "live_empty_only" &&
            new URL(req.url).pathname ===
              "/reading/reader/book/highlight/v:version/"
          ) {
            skippedFallback = true;
            throw Error("fallback_not_taken");
          }
          requireOk(rec && current);
          const v = current;
          current = undefined;
          const { pathname: path, searchParams } = new URL(req.url);
          for (const field of ["iid", "device_id", "install_id"])
            if (searchParams.has(field))
              requireOk(target(searchParams.get(field)));
          const writePath: Record<string, string> = {
            "API-168": "/reading/reader/bookmark/add/",
            "API-169": "/reading/reader/bookmark/del/",
            "API-134": "/reading/bookapi/bookshelf/add/v:version/",
            "API-135": "/reading/bookapi/bookshelf/delete/v:version/",
          };
          requireOk(
            v.effect === "write"
              ? path === writePath[v.id] && req.method === "POST"
              : !Object.values(writePath).includes(path),
          );
          if (v.path) {
            const segments = path.split("/");
            const template = v.path.split("/");
            requireOk(
              v.host === new URL(req.url).origin &&
                template.length === segments.length &&
                template.every((part, i) =>
                  part.startsWith(":") && v.slots?.includes(part.slice(1))
                    ? /^\d{1,24}$/.test(segments[i]!)
                    : part === segments[i],
                ),
            );
          }
          return rec.record(
            v,
            req.url,
            () => direct.send(req),
            (r) => ({ status: r.status, data: r.json() }),
          );
        },
      },
    },
    signal,
  );
  async function call<T>(id: string, fn: () => Promise<T>) {
    if (current?.id === id) return fn();
    current = lookup("tomato", id);
    try {
      const result = await fn();
      requireOk(!current && !rec?.gate.stopped);
      return result;
    } finally {
      current = undefined;
    }
  }
  const shelf = async () =>
    decodeShelf(
      (await call("API-123", () => usr.shelfList("shelf", {}))).json,
      [],
    );
  const chase = async () =>
    list(
      obj((await call("API-170", () => usr.shelfList("chase", {}))).json.data)
        .data_list,
    );
  const history = async () =>
    obj((await call("API-133", () => usr.shelfList("history", {}))).json.data);
  let book = "";
  let item = "";
  let version = "";
  let author = "";
  const find = async () => {
    const r = await call("API-070", () =>
      pub.search("search", { ...page, query: "西游记", tab: "book" }),
    );
    book = target(parseSearchBooks(r.json, 3)[0]?.book_id);
  };
  const directory = async () => {
    const r = await call("API-089", () => pub.directory(book));
    const first = r.items[0];
    if (first) {
      item = decimal(first.item_id);
      version = first.version.startsWith("fallback-") ? "" : first.version;
    }
  };
  const marks = async () => {
    const data = obj(
      (await call("API-145", () => usr.marksRemote("items", { book_id: book })))
        .json.data,
    );
    const rows = list(data.bookmark_data);
    requireOk(data.has_more === false && rows.length < 100);
    return rows;
  };
  let selection: Record<string, string> | undefined;
  let cell = "",
    post = "",
    comment = "",
    topic = "",
    folder = "";
  let paragraph: number | undefined;
  const community = (kind: string) =>
    pub.communityRead(kind, {
      ...page,
      book_id: book,
      item_id: item,
      item_version: version,
      comment_id: comment,
      topic_id: topic,
      para_index: paragraph,
      author_user_id: author,
    });
  const hasBook = () => !!book,
    hasItem = () => !!item;
  const reads: [string, () => Promise<unknown>, (() => boolean)?][] = [
    [
      "API-086",
      async () => {
        const { json } = await pub.discover("short_stories", page);
        const row = first(obj(obj(json.data).cell_view).cell_data ?? json.data);
        post = target(
          row.post_id ?? obj(obj(row.mixed_data).post_data).post_id,
        );
      },
    ],
    [
      "API-102",
      () => pub.bookView("short_story", { ...page, post_id: post }),
      () => !!post,
    ],
    ["API-070", find],
    ["API-071", () => pub.search("suggest", { ...page, query: "西游" })],
    ["API-072", () => pub.search("hot", page)],
    ["API-073", () => pub.search("cue", page)],
    [
      "API-077",
      async () => {
        selection = parseCategories(
          (await pub.discover("categories", page)).json,
        ).find((x) => target(x.category_id))?.selection;
      },
    ],
    [
      "API-079",
      () => pub.discover("category_books", { ...page, selection: selection! }),
      () => !!selection,
    ],
    [
      "API-081",
      async () => {
        cell = target(
          parseMallChannels((await pub.discover("mall", page)).json)
            .rank_cards[0]?.cell_id,
        );
      },
    ],
    [
      "API-085",
      () => pub.discover("rank", { ...page, cell_id: cell }),
      () => !!cell,
    ],
    [
      "API-088",
      async () => {
        author = target((await pub.bookDetail(book)).data.author_id);
      },
      hasBook,
    ],
    ["API-089", directory, hasBook],
    [
      "API-090",
      async () => {
        const row = obj((await pub.itemInfo([item], book)).data[0]);
        if (row.item_id !== undefined) requireOk(target(row.item_id) === item);
        if (row.version) version = String(row.version);
      },
      hasItem,
    ],
    ["API-092", () => pub.summaries(book, [item]), hasItem],
    [
      "API-096",
      () => pub.bookView("author", { ...page, author_id: author }),
      () => !!author,
    ],
    [
      "API-100",
      () => pub.bookView("urge", { ...page, book_id: book, item_id: item }),
      hasItem,
    ],
    ["API-101", () => pub.searchBookText(book, "西游", 0, 5), hasBook],
    [
      "API-105",
      async () => {
        comment = target(
          parseComments((await community("book_reviews")).json).comments[0]
            ?.comment_id,
        );
      },
      hasBook,
    ],
    ["API-113", () => community("replies"), () => !!comment],
    ["API-163", () => community("comment_detail"), () => !!comment],
    ["API-109", () => community("chapter_comments"), hasItem],
    [
      "API-110",
      async () => {
        paragraph = parseParaCounts((await community("para_counts")).json)[0]
          ?.para_index;
      },
      () => !!item && !!version,
    ],
    [
      "API-111",
      () => community("para_comments"),
      () => paragraph !== undefined,
    ],
    ["API-112", () => community("bullet_comments"), hasItem],
    ["API-118", () => community("circle_forum"), hasItem],
    ["API-115", () => community("excerpts"), hasBook],
    [
      "API-116",
      async () => {
        topic = target(
          parseTopics((await community("circle_topics")).json)[0]?.topic_id,
        );
      },
      hasBook,
    ],
    ["API-176", () => community("topic"), () => !!topic],
    ["API-177", () => community("topic_comments"), () => !!topic],
    ["API-117", () => community("circle_comments"), hasBook],
    ["API-178", () => community("praise_status"), hasBook],
    ["API-179", () => community("praise_list"), hasBook],
    ["API-144", () => usr.marksRemote("books", page)],
    ["API-123", shelf],
    ["API-170", chase],
    ["API-133", history],
    [
      "API-126",
      async () => {
        folder = target(
          first((await usr.shelfFolders(0)).data.folder_list).folder_id,
        );
      },
    ],
    ["API-127", () => usr.shelfFolders(0, folder), () => !!folder],
    ["API-137", () => usr.progressList("all", page)],
    ["API-128", () => usr.shelfList("topping", {})],
    ["API-129", () => usr.shelfList("tabs", {})],
    ["API-180", () => usr.shelfList("subscriptions", page)],
    ["API-181", () => usr.shelfList("panel_info", {})],
    ["API-165", () => usr.messages("summary", page)],
    [
      "API-130",
      async () =>
        decodeDetails(
          (await usr.shelfList("enrich", { books: [{ book_id: book }] })).json,
          [book],
          [],
        ),
      hasBook,
    ],
    ["API-145", marks, hasBook],
    ["API-164", () => usr.progressList("books", { book_ids: [book] }), hasBook],
    ["API-175", () => usr.readStatDetail(book), hasBook],
    [
      "API-140",
      () => usr.progressList("read_chapters", { book_id: book }),
      hasBook,
    ],
  ];
  return {
    reads: reads.map(([id]) => id),
    async run() {
      requireOk(rec);
      if (!rec.write) {
        for (const [id, fn, ready] of reads) {
          if (zeroDevice.has(id)) {
            rec.blocked(id, "zero_device_placeholder");
            continue;
          }
          if (!deviceFree.has(id) && !devices.has(kindFor(id))) {
            rec.blocked(id, "missing_device_context");
            continue;
          }
          if (ready && !ready()) {
            rec.blocked(id, "requires_target");
            continue;
          }
          try {
            await call(id, fn);
          } catch (e) {
            if (id !== "API-115" || !skippedFallback || rec.gate.stopped)
              throw e;
            rec.blocked("API-114", "fallback_not_taken");
          }
        }
        return;
      }
      for (const id of blockedShelf) rec.blocked(id, "zero_device_placeholder");
      requireOk(devices.has("maicy"));
      await find();
      requireOk(book);
      await directory();
      requireOk(item && version && !version.startsWith("fallback-"));
      await rec.guard.withOwnedResource({
        initial: async () => {
          requireOk((await marks()).length === 0);
        },
        create: async () => {
          const entry = {
            book_id: book,
            item_id: item,
            bookmark_id: 0,
            hot_line_id: 0,
            bookmark_type: 1,
            bookmark_form_type: 1,
            line_type: 0,
            is_public: false,
            item_version: version,
            modify_time: Date.now(),
            para_content: "",
            line_pos: {
              start_para_index: 0,
              end_para_index: 0,
              start_word_pos: 0,
              end_word_pos: 0,
              start_media_index: 0,
              end_media_index: 0,
            },
          };
          const r = await call("API-168", () =>
            usr.marksRemote("add", { entries: [entry] }),
          );
          const echo = list(obj(r.json.data).bookmark_data);
          requireOk(echo.length === 1);
          return decimal(echo[0]!.bookmark_id);
        },
        owned: async (id) => {
          const rows = await marks();
          const r = rows[0];
          requireOk(
            rows.length === 1 &&
              r &&
              decimal(r.bookmark_id) === id &&
              decimal(r.book_id) === book &&
              decimal(r.item_id) === item &&
              r.is_public !== true,
          );
        },
        exercise: async () => {},
        remove: async (id) => {
          await call("API-169", () =>
            usr.marksRemote("delete", { bookmark_ids: [id] }),
          );
        },
        verify: async () => {
          requireOk((await marks()).length === 0);
          rec.verified.push("bookmark");
        },
      });
    },
  };
}
function music(rec?: Recorder, raw?: unknown) {
  const session = rec
    ? z
        .object({
          account_id: z.string(),
          device: z.object({
            deviceId: z.string().min(1),
            sDeviceId: z.string().min(1),
          }),
          credentials,
        })
        .parse(raw)
    : undefined;
  const uid = session ? decimal(session.account_id) : "";
  const direct = new DirectFetchTransport();
  const signal = new AbortController().signal;
  let activeCall: { endpoint: Endpoint; args: Input } | undefined;
  const protocol = createProtocol(
    {
      async send(req, sig) {
        requireOk(rec);
        requireOk(activeCall);
        const send = () => direct.send(req, sig);
        requireOk(
          !endpoints[req.endpoint].android &&
            req.endpoint !== "fingerprint" &&
            req.endpoint !== "unifymatch",
        );
        if (req.endpoint === "register") {
          requireOk(!rec.write);
          return rec.gate.send(channels.eapi, send, (r) => ({
            status: 200,
            data: r.data,
          }));
        }
        requireOk(req.endpoint === activeCall.endpoint);
        return rec.gate.send(
          channels[endpoints[req.endpoint].channel],
          send,
          (r) => ({ status: 200, data: r.data }),
          activeCall,
        );
      },
    },
    session?.device ?? { deviceId: "", sDeviceId: "" },
  );
  const api = session
    ? protocol.user(session.credentials, async () => {
        requireOk(rec?.write && rec.guard.pending);
      })
    : undefined;
  async function request(id: Endpoint, args: Input) {
    requireOk(api && rec && !activeCall);
    const e = endpoints[id];
    requireOk(!e.auth);
    activeCall = { endpoint: id, args };
    try {
      return await rec.record(
        lookup("netease", id),
        channels[e.channel],
        async () =>
          obj(
            await (e.lane === "user"
              ? api.request(id as BusinessEndpoint<"user">, args, signal)
              : protocol.anon.request(
                  id as BusinessEndpoint<"anon">,
                  args,
                  signal,
                )),
          ),
        (data) => ({ status: 200, data }),
      );
    } finally {
      activeCall = undefined;
    }
  }
  const reads = {
    ...musicReads(uid, song),
    mvs: {
      ...page,
      total: "true",
      tags: JSON.stringify({ 地区: "全部", 类型: "全部", 排序: "上升最快" }),
    },
  };
  let album = "",
    mv = "",
    cate = "",
    radio = "",
    episode = "",
    tag = "",
    threadId = "",
    parent = "";
  const style = () =>
    tag ? { tagId: tag, size: page.limit, cursor: 0, sort: 0 } : undefined;
  const chained: Partial<
    Record<BusinessEndpoint<"anon">, () => Input | undefined>
  > = {
    album: () => (album ? { ...page, id: album } : undefined),
    mv: () => (mv ? { ...page, id: mv, mvid: mv } : undefined),
    similarMvs: () => (mv ? { limit: page.limit, mvid: mv } : undefined),
    categoryPodcasts: () => (cate ? { ...page, cateId: cate } : undefined),
    podcast: () => (radio ? { ...page, id: radio } : undefined),
    programs: () =>
      radio ? { ...page, id: radio, radioId: radio } : undefined,
    episode: () => (episode ? { ...page, id: episode } : undefined),
    comments: () =>
      threadId
        ? {
            threadId,
            cursor: "0",
            pageNo: 1,
            pageSize: page.limit,
            sortType: 3,
            showInner: true,
          }
        : undefined,
    replies: () =>
      parent
        ? { threadId, parentCommentId: parent, time: "-1", limit: page.limit }
        : undefined,
    styleHead: () => (tag ? { tagId: tag } : undefined),
    styleSongs: style,
    styleAlbums: style,
    styleArtists: style,
    stylePlaylists: style,
  };
  function collect(id: string, d: Record<string, unknown>) {
    if (id === "artistAlbums" || id === "newAlbums")
      album ||= target(first(d.hotAlbums ?? d.albums).id);
    if (["artistMvs", "topMvs", "firstMvs"].includes(id))
      mv ||= target(first(d.mvs ?? d.data).id);
    if (id === "podcastCategories") cate = target(first(d.categories).id);
    if (id === "podcasts" || id === "categoryPodcasts")
      radio ||= target(first(d.djRadios).id);
    if (id === "topPrograms")
      episode = target(obj(first(d.toplist).program).id);
    if (id === "programs") episode = target(first(d.programs).id) || episode;
    if (id === "tracks" && target(first(d.songs).id))
      threadId = thread("track", decimal(first(d.songs).id));
    if (id === "playlist" && target(obj(d.playlist).id))
      threadId ||= thread("playlist", decimal(obj(d.playlist).id));
    if (id === "comments")
      parent = target(first(obj(d.data).comments).commentId);
    if (id === "styles") {
      const data = obj(d.data);
      const row = first(data.tags ?? data.list ?? d.data);
      const child = first(row.childrenTags);
      tag = target(child.tagId ?? child.id ?? row.tagId ?? row.id);
    }
  }
  const detail = async (id: string) =>
    request("privatePlaylist", { id, n: 100000, s: 0 });
  const library = async () => {
    const r = await request("library", { uid, limit: 2000, offset: 0 });
    requireOk(r.more === false);
    const rows = list(r.playlist);
    requireOk(
      rows.some((x) => x.specialType === 5 && String(x.userId) === uid),
    );
    return rows.map((v) => decimal(v.id)).sort();
  };
  const profile = async () => {
    const r = await request("myProfile", { id: uid });
    requireOk(decimal(obj(r.profile).userId) === uid);
  };
  return {
    reads: [...Object.keys(reads), "privatePlaylist", ...Object.keys(chained)],
    async run() {
      requireOk(rec);
      if (!rec.write) {
        for (const [id, args] of Object.entries(reads)) {
          if (id === "myProfile") {
            await profile();
            continue;
          }
          const data = await request(id as Endpoint, args);
          if (id === "library") {
            const mine = list(data.playlist).find(
              (x) => x.specialType === 5 && String(x.userId) === uid,
            );
            if (mine) {
              const pid = decimal(mine.id);
              endpoints.privatePlaylist.contract.decode(await detail(pid), pid);
            } else rec.blocked("privatePlaylist", "requires_target");
          }
          if (id === "playlist")
            endpoints.playlist.contract.decode(data, reads.playlist.id);
          if (id === "tracks") endpoints.tracks.contract.decode(data, [song]);
          collect(id, data);
        }
        for (const [id, prepare] of Object.entries(chained)) {
          const args = prepare();
          if (!args) {
            rec.blocked(id, "requires_target");
            continue;
          }
          collect(id, await request(id as BusinessEndpoint<"anon">, args));
        }
        return;
      }
      let initial: string[] = [];
      const name = "私密验证-" + crypto.randomUUID().slice(0, 8);
      const renamed = name + "-2";
      const check = async (id: string, title: string, ids: string[]) => {
        const d = await detail(id);
        const c = endpoints.privatePlaylist.contract;
        requireOk(c.decodeOwner(d, id) === uid);
        const { rows } = c.decode(d, id);
        const p = obj(d.playlist);
        requireOk(
          p.privacy === 10 &&
            p.name === title &&
            JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(ids),
        );
        return p;
      };
      await rec.guard.withOwnedResource({
        initial: async () => {
          await profile();
          initial = await library();
        },
        create: async () => {
          const data = await request("create", {
            name,
            privacy: 10,
            type: "NORMAL",
          });
          const id = decimal(obj(data.playlist).id ?? data.id);
          requireOk(!initial.includes(id));
          return id;
        },
        owned: async (id) => {
          await check(id, name, []);
          rec.gate.confirmPrivate(id);
        },
        exercise: async (id, defer) => {
          try {
            await request("rename", { id, name: renamed });
            await request("description", { id, desc: name });
            await request("tags", { id, tags: [playlistTags[0]] });
            const p = await check(id, renamed, []);
            requireOk(
              p.description === name &&
                Array.isArray(p.tags) &&
                p.tags.includes(playlistTags[0]),
            );
            const edit = async (op: string) => {
              await request("editTracks", {
                pid: id,
                op,
                trackIds: JSON.stringify([song]),
                imme: "true",
              });
            };
            await edit("add");
            defer(async () => {
              await edit("del");
              await check(id, renamed, []);
            });
            await check(id, renamed, [song]);
          } catch (e) {
            rec.gate.stopped = true;
            throw e;
          }
        },
        remove: async (id) => {
          await request("removePlaylist", { ids: JSON.stringify([id]) });
        },
        verify: async () => {
          requireOk(
            JSON.stringify(await library()) === JSON.stringify(initial),
          );
          rec.verified.push("privatePlaylist");
        },
      });
    },
  };
}
export async function main(args: string[]) {
  localOnly();
  const {
    values: { service, mode = "readonly", plan, "allow-alt-write": allow },
  } = parseArgs({
    args,
    options: {
      service: { type: "string" },
      mode: { type: "string" },
      plan: { type: "boolean" },
      "allow-alt-write": { type: "boolean" },
    },
  });
  requireOk(service === "tomato" || service === "netease");
  const factory = service === "tomato" ? tomato : music;
  const write = mode === "write-roundtrip";
  requireOk((mode === "readonly" && !allow) || (write && (allow || plan)));
  const reads = factory().reads;
  const rows = variants
    .filter((v) => v.service === service)
    .map(({ id, lane, variant, reason }) => ({
      id,
      lane,
      variant,
      policy: zeroDevice.has(id)
        ? "blocked(zero_device_placeholder)"
        : reads.includes(id) &&
            variant !== "unsigned" &&
            !(variant === "web" && id === "API-133")
          ? "readonly_safe"
          : writes.has(id)
            ? "write_roundtrip"
            : (reason ?? "requires_target"),
    }));
  if (plan) {
    process.stdout.write(JSON.stringify(rows) + "\n");
    return;
  }
  return exclusive(async () => {
    const session = readSession(service);
    const output = capture(service);
    const rec = new Recorder(service, output, write);
    let status = "complete";
    try {
      if (write && rec.guard.pending) throw Error("cleanup_pending");
      await factory(rec, session).run();
    } catch {
      status = rec.guard.pending
        ? "cleanup_pending"
        : rec.gate.stopped
          ? "circuit_broken"
          : "precondition_or_parser";
      process.exitCode = 1;
    }
    const report = {
      run: output.run,
      service,
      mode,
      status,
      failure: rec.gate.failure,
      cleanup_pending: Number(rec.guard.pending),
      cleanup_scope: "this_run",
      verified: rec.verified,
      events: rec.events,
      rows,
    };
    output.save("report", report);
    process.stdout.write(
      JSON.stringify({
        run: output.run,
        status,
        cleanup_pending: report.cleanup_pending,
        events: rec.events.length,
      }) + "\n",
    );
  });
}
if (import.meta.main)
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write("Probe blocked\n");
    process.exitCode = 1;
  });
