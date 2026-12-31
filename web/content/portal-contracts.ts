import { entries, type Tool } from "./portal";

export function portalContracts(
  discovery: readonly Tool[],
): { name: string; data: readonly object[] }[] {
  return entries.map(({ slug }) => ({
    name: slug + ".json",
    data: discovery
      .filter((t) => t.service === slug)
      .map(({ name, description, annotations, inputSchema, outputSchema }) => ({
        name,
        description,
        annotations,
        inputSchema,
        outputSchema,
      })),
  }));
}
