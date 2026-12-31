import { catalog, type Entry } from "../../catalog";
import { wireInputs } from "../../shared/tools";
import {
  projectDirect,
  projectHub,
  projectPlatform,
  wireTool,
} from "../../shared/wire-catalog";
import { entries, type Tool } from "./portal";

export type Listing = Pick<
  Tool,
  "name" | "title" | "description" | "annotations"
>;
export function portalGroups(discovery: readonly Tool[]) {
  const access = {
    allowed: new Set(discovery.map((t) => t.id)),
    map: Object.fromEntries(
      catalog.map((e) => [e.slug, e.tools.map((t) => t.name)]),
    ),
  };
  const hub = projectHub(wireInputs, discovery, catalog, access).tools;
  const files = catalog.find((e) => e.slug === "files")!;
  const services = entries.map((entry) => {
    const mounted = projectDirect<Tool, Entry, never>(
      wireInputs,
      discovery,
      files,
      entry,
      access,
    );
    const tools = mounted
      .filter((t) => t.owner === entry)
      .map((t) => wireTool(t.def));
    if (tools.length !== entry.tools.length)
      throw Error(entry.slug + " 工具目录不完整");
    return {
      entry,
      tools,
      companions: entry.fileIO
        ? mounted.filter((t) => t.owner === files).map((t) => wireTool(t.def))
        : [],
    };
  });
  const platform = projectPlatform(wireInputs).map((t) => wireTool(t.def));
  return { hub, services, platform };
}

export function portalContracts(
  discovery: readonly Tool[],
): { name: string; data: readonly object[] }[] {
  const { hub, services, platform } = portalGroups(discovery);
  return [
    { name: "hub.json", data: hub },
    ...services.map(({ entry, tools }) => ({
      name: entry.slug + ".json",
      data: tools,
    })),
    { name: "platform.json", data: platform },
  ];
}
