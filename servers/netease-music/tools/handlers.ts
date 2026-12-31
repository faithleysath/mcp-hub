import type { Handlers } from "../../../shared/mcp";
import type { tools } from "../tools";
import type { NeteaseContext } from "../ports";
import { search_music, discover_music } from "./search";
import { get_track, get_catalog_entity, list_comments } from "./catalog";
import { get_playlist } from "./playlist";
import {
  get_account_status,
  list_library,
  get_recommendations,
  get_listening_history,
} from "./personal";
import { list_messages } from "./messages";
import {
  manage_cloud,
  manage_playlist,
  update_playlist_tracks,
  update_library,
  post_feedback,
} from "./mutations";
import { recognize_track } from "./recognize";
export const handlers = {
  recognize_track,
  search_music,
  discover_music,
  get_track,
  get_playlist,
  get_catalog_entity,
  list_comments,
  get_account_status,
  list_library,
  get_recommendations,
  get_listening_history,
  list_messages,
  manage_cloud,
  manage_playlist,
  update_playlist_tracks,
  update_library,
  post_feedback,
} satisfies Handlers<typeof tools, NeteaseContext>;
