import { tools } from "./tools";
export const manifest = {
  slug: "ai",
  serverInfo: { name: "ai", version: "1.0.0" },
  instructions:
    "Process private files or supplied content. Use list_models to check enabled capabilities.",
  tools,
};
