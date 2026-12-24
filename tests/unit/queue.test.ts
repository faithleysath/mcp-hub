import { it, expect } from "vitest";
import { Busy, Expired, serialize } from "../../servers/tomato-novel/guard";
import {
  normalizeBookDetail,
  normalizeDirectory,
  normalizeMediaItem,
} from "../../servers/tomato-novel/normalize";
it("bounds queued calls to eight, expires and propagates cancellation", async () => {
  const signal = new AbortController().signal;
  let aborted = false;
  const first = serialize(
    signal,
    (s) =>
      new Promise<void>((resolve) =>
        s.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }),
      ),
    25,
  );
  const queue = Array.from({ length: 8 }, () =>
    serialize(signal, async () => 1),
  );
  await expect(serialize(signal, async () => 2)).rejects.toThrow(Busy);
  await expect(first).rejects.toThrow(Expired);
  await Promise.all(queue);
  expect(aborted).toBe(true);
});

it("slices before reading chapters and rejects non-novel cards", () => {
  const skip = {
    get title() {
      throw Error("off-page");
    },
  };
  expect(
    normalizeDirectory(
      { data: { item_data_list: [skip, { item_id: 7 }, skip] } },
      "1",
      1,
      1,
    ),
  ).toMatchObject({ chapters: [{ index: 2, item_id: "7" }], next_offset: 2 });
  for (const kind of ["manju", "video"])
    expect(
      normalizeMediaItem({
        kind,
        episodeId: "4",
        book_data: { series_id_str: "3", series_id: 2 },
      }),
    ).toBeNull();
});

it.each([{ genre: 4 }, { genre: "205" }, { genre: 1, genre_type: "110" }])(
  "excludes non-novel genre %o in discovery and details",
  (fields) => {
    const data = { book_id: "12", book_name: "作品", ...fields };
    expect(normalizeMediaItem(data)).toBeNull();
    expect(normalizeBookDetail.bind(null, { data })).toThrow(
      "Novel unavailable",
    );
  },
);
it("keeps novels with zero media IDs and a non-media genre", () => {
  const data = {
    book_id: "12",
    book_name: "小说",
    genre: 1,
    genre_type: 4,
    series_id_str: "0",
    video_id: "",
    album_id: 0,
  };
  expect(normalizeMediaItem(data)).toMatchObject({ id: "12", kind: "book" });
  expect(normalizeBookDetail({ data })).toMatchObject({ id: "12" });
});
