import { uploadImage, uploadSong } from "./uploads";
import { MusicError } from "../errors";
import type { MusicHandlers } from "../tools";
import type { NeteaseContext } from "../ports";
import { arr, obj, rid, meta, user, need, thread } from "./common";
import { checkOwner, owned } from "./playlist";

async function invalidate(c: NeteaseContext, id: string) {
  const key = "playlist:" + id;
  await Promise.all([
    c.publicCache.invalidate(key),
    user(c).cache.invalidate(key),
  ]);
}
function permutation(before: string[], after: string[]) {
  const set = new Set(before);
  if (before.length !== after.length || after.some((id) => !set.has(id)))
    throw new MusicError("INVALID_ARGUMENTS");
}
export const manage_cloud: MusicHandlers["manage_cloud"] = async (a, c) => {
  const u = user(c);
  if (a.action === "upload") {
    if (a.confirm_upload !== true) throw new MusicError("INVALID_ARGUMENTS");
    const id = await uploadSong(c, need(a.file_id), a);
    return { ...meta("user"), id, matched_song_id: null, deleted_count: null };
  }
  if (a.action === "delete") {
    if (a.confirm_delete !== true) throw new MusicError("INVALID_ARGUMENTS");
    const songIds = need(a.song_ids);
    const result = obj(
      await u.api.request("cloudDelete", { songIds }, c.signal),
    );
    if (result.data === false) throw new MusicError("UPSTREAM_REJECTED");
    return {
      ...meta("user"),
      id: need(songIds[0]),
      matched_song_id: null,
      deleted_count: songIds.length,
    };
  }
  const id = need(a.song_id),
    adjustSongId = need(a.adjust_song_id);
  const result = obj(
    await u.api.request(
      "cloudMatch",
      {
        userId: u.id,
        songId: id,
        adjustSongId,
      },
      c.signal,
    ),
  );
  if (result.data === false) throw new MusicError("UPSTREAM_REJECTED");
  const match = obj(result.matchData);
  return {
    ...meta("user"),
    id,
    deleted_count: null,
    matched_song_id:
      adjustSongId === "0"
        ? rid(obj(match.simpleSong).id ?? "0")
        : rid(match.songId ?? adjustSongId),
  };
};
export const manage_playlist: MusicHandlers["manage_playlist"] = async (
  a,
  c,
) => {
  const u = user(c);
  return u.withPlaylistLock(async (signal, checkedDeadline) => {
    const api = u.api;
    if (a.action === "create") {
      if (a.privacy === "public" && !a.confirm_public)
        throw new MusicError("INVALID_ARGUMENTS");
      const d = obj(
        await api.request(
          "create",
          {
            name: need(a.name),
            privacy: a.privacy === "public" ? 0 : 10,
            type: "NORMAL",
          },
          signal,
        ),
      );
      const privacy = obj(d.playlist).privacy ?? d.privacy;
      return {
        ...meta("user"),
        id: rid(obj(d.playlist).id ?? d.id),
        ...(privacy === 0 || privacy === 10
          ? {
              privacy:
                privacy === 0 ? ("public" as const) : ("private" as const),
            }
          : {}),
      };
    }
    if (a.action === "reorder_playlists") {
      const ids = need(a.playlist_ids);
      const current = obj(
        await api.request(
          "library",
          { uid: u.id, limit: 2000, offset: 0 },
          signal,
        ),
      );
      if (current.more) throw new MusicError("INCOMPLETE_PLAYLIST");
      permutation(
        arr(current.playlist).map((x) => rid(obj(x).id)),
        ids,
      );
      await api.request("order", { ids: JSON.stringify(ids) }, signal);
      return { ...meta("user"), id: need(ids[0]) };
    }
    const id = need(a.playlist_id);
    if (a.action !== "recover") await checkOwner(c, id, signal);
    try {
      if (a.action === "delete") {
        if (a.confirm_delete !== true)
          throw new MusicError("INVALID_ARGUMENTS");
        await api.request(
          "removePlaylist",
          { ids: JSON.stringify([id]) },
          signal,
        );
        await u.snapshots.discard(id, await checkedDeadline());
      } else if (a.action === "update_cover") {
        const coverImgId = await uploadImage(c, need(a.file_id), signal);
        await api.request("cover", { id, coverImgId }, signal);
      } else if (a.action === "make_public") {
        if (a.confirm_public !== true)
          throw new MusicError("INVALID_ARGUMENTS");
        await api.request("playlistPublic", { id, privacy: 0 }, signal);
      } else if (a.action === "recover")
        await api.request("recover", { ids: JSON.stringify([id]) }, signal);
      else {
        if (a.name !== undefined)
          await api.request("rename", { id, name: a.name }, signal);
        if (a.description !== undefined)
          await api.request("description", { id, desc: a.description }, signal);
        if (a.tags) await api.request("tags", { id, tags: a.tags }, signal);
      }
      return { ...meta("user"), id };
    } finally {
      await invalidate(c, id);
    }
  });
};
export const update_playlist_tracks: MusicHandlers["update_playlist_tracks"] =
  async (a, c) => {
    const u = user(c),
      id = a.playlist_id;
    return u.withPlaylistLock(async (signal, checkedDeadline) => {
      const read = async () =>
        (await owned(c, id, signal)).rows.map((x) => x.id);
      const before = await read(),
        present = new Set(before);
      let remove: string[] = [],
        add: string[] = [],
        target: string[],
        reorder = false;
      const undo =
        a.action === "undo"
          ? await u.snapshots.undo(id, need(a.snapshot_id), before)
          : null;
      if (undo) ({ remove, add, target, reorder } = undo);
      else {
        const ids = need(a.track_ids);
        if (a.action === "add") {
          add = ids.filter((x) => !present.has(x));
          // manipulate/tracks prepends each submitted ID in turn.
          target = [...add.toReversed(), ...before];
        } else if (a.action === "remove") {
          const drop = new Set(ids);
          remove = before.filter((x) => drop.has(x));
          target = before.filter((x) => !drop.has(x));
        } else {
          permutation(before, ids);
          target = ids;
          reorder = true;
        }
      }
      if (remove.length > 20 && a.confirm_bulk !== true)
        throw new MusicError("CONFIRM_BULK");
      if (
        before.length === target.length &&
        before.every((x, i) => x === target[i])
      )
        throw new MusicError("NO_CHANGE");
      signal.throwIfAborted();
      const snapshot_id =
        a.action === "undo"
          ? await need(undo).prepare()
          : await u.snapshots.prepare(id, a.action, before, target);
      const edit = async (op: string, ids: string[]) => {
        const result = obj(
          await u.api.request(
            "editTracks",
            { pid: id, op, trackIds: JSON.stringify(ids), imme: "true" },
            signal,
          ),
        );
        if (
          obj(result.body).code !== undefined &&
          obj(result.body).code !== 200
        )
          throw new MusicError("UPSTREAM_REJECTED");
      };
      try {
        if (remove.length) await edit("del", remove);
        if (add.length) await edit("add", add);
        if (reorder) await edit("update", target);
        const actual = await read();
        signal.throwIfAborted();
        if (
          !(await u.snapshots.confirm(
            id,
            snapshot_id,
            actual,
            await checkedDeadline(),
          ))
        )
          throw new MusicError("UNCONFIRMED");
        return {
          ...meta("user"),
          id,
          snapshot_id,
          track_count: actual.length,
          added_count: add.length,
          removed_count: remove.length,
          skipped_ids:
            a.action === "add" || a.action === "remove"
              ? need(a.track_ids).filter(
                  (x) => present.has(x) === (a.action === "add"),
                )
              : [],
        };
      } finally {
        await invalidate(c, id);
      }
    });
  };
export const update_library: MusicHandlers["update_library"] = async (a, c) => {
  const u = user(c);
  const { action } = a;
  if (action === "update_avatar") {
    if (a.confirm_avatar !== true) throw new MusicError("INVALID_ARGUMENTS");
    const imgid = await uploadImage(c, need(a.file_id), c.signal);
    await u.api.request("avatar", { imgid }, c.signal);
    return { ...meta("user"), id: u.id };
  }
  const id = need(a.id);
  if (action === "follow_user" || action === "unfollow_user") {
    if (a.confirm_follow !== true || id === u.id)
      throw new MusicError("INVALID_ARGUMENTS");
    const result = obj(
      await u.api.request(
        action === "follow_user" ? "followUser" : "unfollowUser",
        { id },
        c.signal,
      ),
    );
    if (result.data === false) throw new MusicError("UPSTREAM_REJECTED");
    return { ...meta("user"), id };
  }
  if (action === "like_track" || action === "unlike_track") {
    return u.withPlaylistLock(async (signal) => {
      const data = obj(
        await u.api.request(
          "library",
          { uid: u.id, offset: 0, limit: 1000 },
          signal,
        ),
      );
      const liked = arr(data.playlist)
        .map(obj)
        .find(
          (x) =>
            x.specialType === 5 &&
            String(x.userId ?? obj(x.creator).userId) === u.id,
        );
      try {
        await u.api.request(
          "like",
          {
            trackId: id,
            like: action === "like_track",
            time: 3,
            alg: "itembased",
          },
          signal,
        );
      } finally {
        if (liked) await invalidate(c, rid(liked.id));
      }
      return { ...meta("user"), id };
    });
  }
  const endpoint = (
    {
      subscribe_artist: "subscribeArtist",
      unsubscribe_artist: "unsubscribeArtist",
      subscribe_album: "subscribeAlbum",
      unsubscribe_album: "unsubscribeAlbum",
      subscribe_playlist: "subscribePlaylist",
      unsubscribe_playlist: "unsubscribePlaylist",
      subscribe_mv: "subscribeMv",
      unsubscribe_mv: "unsubscribeMv",
      subscribe_podcast: "subscribePodcast",
      unsubscribe_podcast: "unsubscribePodcast",
    } as const
  )[action];
  try {
    await u.api.request(
      endpoint,
      action.endsWith("_mv")
        ? { mvId: id, mvIds: JSON.stringify([id]) }
        : action.endsWith("_artist")
          ? { artistId: id, artistIds: JSON.stringify([id]) }
          : action.endsWith("_podcast")
            ? { rid: id }
            : { id },
      c.signal,
    );
  } finally {
    if (action.endsWith("_playlist")) await invalidate(c, id);
  }
  return { ...meta("user"), id };
};
export const post_feedback: MusicHandlers["post_feedback"] = async (a, c) => {
  const u = user(c),
    id = a.id;
  if (a.action === "dislike_daily_track" || a.action === "trash_fm_track") {
    try {
      await u.api.request(
        a.action === "dislike_daily_track" ? "dislike" : "trash",
        a.action === "dislike_daily_track"
          ? { resId: id, resType: 4, sceneType: 1 }
          : { songId: id },
        c.signal,
      );
    } finally {
      await u.cache.invalidate("daily_tracks");
    }
  } else if (a.action === "like_episode" || a.action === "unlike_episode") {
    await u.api.request(
      a.action === "like_episode" ? "likeResource" : "unlikeResource",
      { threadId: thread("episode", id) },
      c.signal,
    );
  } else
    await u.api.request(
      a.action === "like_comment" ? "likeComment" : "unlikeComment",
      {
        threadId: thread(need(a.resource_type), id),
        commentId: need(a.comment_id),
      },
      c.signal,
    );
  return { ...meta("user"), id };
};
