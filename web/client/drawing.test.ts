import { expect, it } from "vitest";
import { flowerKind } from "./drawing";

it("matches client keywords regardless of case or ID", () => {
  const names = [
    "Claude Desktop",
    "CURSOR",
    "ChatGPT",
    "Gemini CLI",
    "OpenCode",
    "VS Code Codex",
  ];
  expect(names.map((name) => flowerKind(name, "same"))).toEqual([
    0, 1, 2, 3, 4, 5,
  ]);
});

it("uses the stable client ID for unknown names", () => {
  expect(flowerKind("My app", "a")).toBe(1);
  expect(flowerKind("Renamed", "a")).toBe(1);
  expect(flowerKind("My app", "b")).toBe(2);
});

it("keeps flower plates when an earlier client is removed", () => {
  const clients = ["Claude", "test", "Cursor", "other"].map((name, i) => ({
    name,
    id: String(i),
  }));
  const kinds = (rows: typeof clients) =>
    rows.map(({ name, id }) => flowerKind(name, id));
  expect(kinds(clients.slice(1))).toEqual(kinds(clients).slice(1));
});
