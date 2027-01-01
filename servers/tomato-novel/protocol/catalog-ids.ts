const tools = {
  search_books: ["API-070", "API-071", "API-072", "API-073", "API-087"],
  discover_catalog: [
    "API-077",
    "API-079",
    "API-081",
    "API-082",
    "API-085",
    "API-086",
  ],
  get_book: [
    "API-088",
    "API-094",
    "API-096",
    "API-098",
    "API-099",
    "API-100",
    "API-102",
    "API-103",
  ],
  get_directory: ["API-089", "API-090", "API-092"],
  get_chapter: ["API-104"],
  search_book_text: ["API-101"],
  list_user_profile: ["API-097", "API-174"],
  list_community: [
    "API-105",
    "API-109",
    "API-110",
    "API-111",
    "API-112",
    "API-113",
    "API-114",
    "API-115",
    "API-116",
    "API-117",
    "API-118",
    "API-163",
    "API-176",
    "API-177",
    "API-178",
    "API-179",
  ],
  list_shelf: [
    "API-123",
    "API-126",
    "API-127",
    "API-128",
    "API-129",
    "API-180",
    "API-181",
    "API-130",
    "API-133",
    "API-170",
  ],
  get_progress: ["API-137", "API-140", "API-164", "API-175", "API-182"],
  list_marks: ["API-144", "API-145"],
  list_messages: ["API-165", "API-166", "API-167"],
  search_library: [],
  get_library_status: [],
  post_community: ["API-119", "API-120", "API-122", "API-172", "API-173"],
  update_shelf: ["API-134", "API-135", "API-136", "API-171"],
  put_progress: ["API-142"],
  put_mark: ["API-168", "API-169"],
  manage_library: [],
} as const satisfies Record<string, readonly string[]>;
type ToolId = (typeof tools)[keyof typeof tools][number];
export const TOOL_API_IDS: typeof tools & Record<string, readonly ToolId[]> =
  tools;

export const MODAL_API_IDS = [
  "API-146",
  "API-147",
  "API-148",
  "API-149",
] as const;

export const PROTOCOL_API_IDS = [
  "API-106",
  "API-150",
  "API-151",
  "API-152",
  "API-153",
  "API-154",
  "API-155",
  "API-156",
  "API-157",
  "API-159",
  "API-160",
] as const;

export type TomatoId =
  ToolId | (typeof MODAL_API_IDS)[number] | (typeof PROTOCOL_API_IDS)[number];
export const ALL_UPSTREAM_IDS: readonly TomatoId[] = [
  ...Object.values(TOOL_API_IDS).flat(),
  ...MODAL_API_IDS,
  ...PROTOCOL_API_IDS,
].sort();

export const FALLBACK_CHAINS = {
  chapter: ["API-104", "API-154", "API-155", "API-156"],
  directory: ["API-089", "API-157"],
  search: ["API-070", "API-160"],
  bookReviews: ["API-105", "API-106"],
  paraComments: ["API-111", "API-159"],
  readChapters: ["API-140", "API-182"],
} as const;
