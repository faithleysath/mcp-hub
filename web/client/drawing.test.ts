import { expect, it } from "vitest";
import { stemStart } from "./entrance";
import { desktopCaption, flowerKind } from "./drawing";

it("keeps the sixth desktop label clear of the adjacent 77-unit petals", () => {
  const { limit, right } = desktopCaption(5);
  expect(limit).toBeGreaterThan(80);
  expect(705 + right).toBeLessThan(800 - 77);
  expect(desktopCaption(0).limit).toBe(180);
});

it("alternates sides without skipping a beat on partial pages", () => {
  for (const order of [
    [0],
    [0, 1],
    [0, 2, 1],
    [0, 2, 1, 3],
    [0, 3, 1, 4, 2],
    [0, 3, 1, 4, 2, 5],
  ]) {
    expect(order.map((i) => stemStart(order.length, i))).toEqual(
      order.map((_, beat) => 61 + 54 * beat),
    );
  }
});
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
