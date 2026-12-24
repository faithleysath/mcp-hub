import { ordinary, rows } from "./ordinary";
import { snapshot } from "../pagination";
const base = "https://api.live.bilibili.com/room/v1/";
export const liveTools = [
  ordinary(
    "list_live_areas",
    "Live categories",
    "Browse live streaming areas, optionally within one parent category.",
    async (a, get) => {
      const groups = rows(await get(base + "Area/getList"));
      return snapshot(
        groups
          .filter((g) => !a.parent_id || String(g.id) === a.parent_id)
          .flatMap((g) =>
            rows(g.list).map((x) => ({
              area_id: String(x.id),
              name: x.name,
              parent_id: String(g.id),
              parent: g.name,
            })),
          ),
        a,
      );
    },
  ),
  ordinary(
    "get_live_room",
    "Live room",
    "Resolve a room number and read status, audience and category. Use get_user for its host.",
    async ({ room }, get) => {
      const init = await get(base + "Room/room_init", { id: room });
      const d = await get(base + "Room/get_info", { room_id: init.room_id });
      return {
        room: String(init.room_id),
        short_id: Number(init.short_id) > 0 ? String(init.short_id) : undefined,
        uid: String(init.uid),
        title: d.title,
        description: (d.description ?? "").replace(/<[^>]*>/g, ""),
        status: ["offline", "live", "replay"][d.live_status],
        online: d.online,
        area: d.area_name,
        live_time: d.live_time,
      };
    },
  ),
];
