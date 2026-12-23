/**
 * Typed wrappers for unsigned `reading.snssdk.com` endpoints.
 */
import { publicRequest } from './public-client';
import type { JsonObject } from './normalize';

export function searchReaderContent(
  args: {
    book_id: string;
    query: string;
    offset: number;
    count: number;
  },
  signal?: AbortSignal,
): Promise<JsonObject> {
  // Never pass item_id or isForward=true (upstream breaks or ignores them).
  return publicRequest('/reading/bookapi/search/reader_content/v:version/', {
    params: {
      book_id: args.book_id,
      query: args.query,
      count: args.count,
      nextOffset: args.offset,
      forwardOffset: 0,
      isForward: false,
      line_num: 10,
      show_line_num: 10,
    },
    signal,
  });
}

export function getBookHighlights(book_id: string, signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/reader/book/highlight/v:version/', {
    params: { book_id },
    signal,
  });
}

export function listBookExcerpts(
  args: { book_id: string; offset: number; limit: number; item_id?: string },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/excerpt/list/v:version/', {
    params: {
      book_id: args.book_id,
      offset: args.offset,
      limit: args.limit,
      item_id: args.item_id,
    },
    signal,
  });
}

export function listBookComments(
  args: {
    book_id: string;
    offset: number;
    count: number;
    sort?: 'hot' | 'latest';
    include_hot?: boolean;
    session_id?: string;
  },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/novel_comment/book/v:version/', {
    params: {
      book_id: args.book_id,
      offset: args.offset,
      count: args.count,
      sort: args.sort === 'latest' ? 'time' : args.sort === 'hot' ? 'hot' : undefined,
      need_hot_comment: args.include_hot ? 1 : undefined,
      session_id: args.session_id || undefined,
    },
    signal,
  });
}

export function listChapterComments(
  args: {
    book_id: string;
    item_id: string;
    offset: number;
    count: number;
    sort?: 'hot' | 'latest';
    include_replies?: boolean;
  },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/novel_comment/item/v:version/', {
    params: {
      book_id: args.book_id,
      item_id: args.item_id,
      offset: args.offset,
      count: args.count,
      sort: args.sort === 'latest' ? 'time' : args.sort === 'hot' ? 'hot' : undefined,
      need_reply: args.include_replies ? 1 : undefined,
    },
    signal,
  });
}

export function listBulletComments(
  args: { item_id: string; offset: number; count: number },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/item/bullet/comment/v:version/', {
    params: {
      item_id: args.item_id,
      offset: args.offset,
      count: args.count,
    },
    signal,
  });
}

export function listBookTopics(
  args: { book_id: string; offset: number; count: number },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/book/circle/topic/v:version/', {
    params: {
      book_id: args.book_id,
      offset: args.offset,
      count: args.count,
    },
    signal,
  });
}

export function listCircleComments(
  args: { book_id: string; offset: number; count: number },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/book/circle/comment/v:version/', {
    params: {
      book_id: args.book_id,
      offset: args.offset,
      count: args.count,
    },
    signal,
  });
}

// Phase 2 public endpoints
export function searchCharacters(
  args: { query: string; limit: number; cursor?: string; search_id?: string },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/novel/articleapi/character/list/v1/', {
    method: 'POST',
    params: {
      query: args.query,
      limit: args.limit,
      cursor: args.cursor || undefined,
      search_id: args.search_id || undefined,
    },
    signal,
  });
}

export function getReaderRecommendBooks(
  args: { book_id: string; count: number; offset: number; genre_type?: number },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/reader/recommend/book/', {
    params: {
      bookId: args.book_id,
      book_num: args.count,
      enablePage: false,
      genreType: args.genre_type ?? 1,
      offset: args.offset,
    },
    signal,
  });
}

export function getBookDetailRank(book_id: string, signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/detail/rank/v:version/', {
    params: { book_id },
    signal,
  });
}

export function getHotSearchWords(signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/search/hot-search/v:version/', { signal });
}

export function getHotSearchTags(signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/search/hot-tag/v:version/', { signal });
}

export function getSearchCues(signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/search/cue/v:version/', { signal });
}

export function getUrgeUpdate(
  args: { book_id: string; item_id?: string },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/urge_update/get/v:version/', {
    params: {
      book_id: args.book_id,
      item_id: args.item_id || undefined,
      urge_type: 1,
    },
    signal,
  });
}

export function getVideoCategories(signal?: AbortSignal): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/new_category/video/info/v:version/', { signal });
}

// Phase 3 public endpoints
export function getAudioItemComments(
  args: { book_id: string; item_id: string; offset: number; count: number; sort?: 'hot' | 'latest' },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/audio/item/comment/v:version/', {
    params: {
      book_id: args.book_id,
      item_id: args.item_id,
      offset: args.offset,
      count: args.count,
      sort: args.sort === 'latest' ? 'time' : args.sort === 'hot' ? 'hot' : undefined,
      source_page_type: 0,
    },
    signal,
  });
}

export function getComicItemComments(
  args: { book_id: string; item_id: string; offset: number; count: number; sort?: 'hot' | 'latest' },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/comic/item/comment/v:version/', {
    params: {
      book_id: args.book_id,
      item_id: args.item_id,
      offset: args.offset,
      count: args.count,
      sort: args.sort === 'latest' ? 'time' : args.sort === 'hot' ? 'hot' : undefined,
      source_page_type: 0,
    },
    signal,
  });
}

export function getAudioItemDanmaku(
  args: { book_id: string; item_id: string; start_time: number; total_time: number },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/ugc/audio/item/danmaku/v:version/', {
    params: {
      book_id: args.book_id,
      item_id: args.item_id,
      start_time: args.start_time,
      total_time: args.total_time,
    },
    signal,
  });
}

export function getVideoRecommendBooks(
  args: { video_series_id: string },
  signal?: AbortSignal,
): Promise<JsonObject> {
  return publicRequest('/reading/bookapi/video_tab/video_recommend_book/v:version/', {
    params: { video_series_id: args.video_series_id },
    signal,
  });
}
