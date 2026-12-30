import { expect, it } from "vitest";
import { stemStart } from "./entrance";
import { desktopCaption, flowerKind } from "./drawing";

it("keeps desktop labels clear of adjacent 77-unit petals", () => {
  for (let i = 0; i < 6; i++) {
    const { limit, right } = desktopCaption(i);
    expect(limit).toBeGreaterThan(0);
    if (i === 5) expect(705 + right).toBeLessThan(800 - 77);
  }
});

it("schedules stem starts strictly monotonically without skipping beats", () => {
  for (const order of [
    [0],
    [0, 1],
    [0, 2, 1],
    [0, 2, 1, 3],
    [0, 3, 1, 4, 2],
    [0, 3, 1, 4, 2, 5],
  ]) {
    const starts = order.map((i) => stemStart(order.length, i));
    for (let i = 1; i < starts.length; i++)
      expect(starts[i]!).toBeGreaterThan(starts[i - 1]!);
    if (starts.length >= 3)
      expect(starts[2]! - starts[1]!).toBe(starts[1]! - starts[0]!);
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
  const kinds = names.map((name) => flowerKind(name, "same"));
  expect(new Set(kinds).size).toBe(names.length);
});

it("uses the stable client ID within valid plate range for unknown names", () => {
  const a = flowerKind("My app", "a");
  expect(flowerKind("Renamed", "a")).toBe(a);
  expect(Number.isInteger(a) && a >= 0 && a < 6).toBe(true);
  const spread = new Set(
    Array.from({ length: 12 }, (_, i) => flowerKind("My app", "id-" + i)),
  );
  expect(spread.size).toBeGreaterThan(1);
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
