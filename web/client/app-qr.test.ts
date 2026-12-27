import { describe, expect, it } from "vitest";
import { qrPathData } from "./app-qr";

describe("qrPathData", () => {
  it("merges horizontal dark runs into a single path command string", () => {
    const m = [
      [true, true, false],
      [false, true, true],
      [false, false, false],
    ];
    expect(qrPathData(m)).toEqual({
      size: 3,
      d: "M0 0h2v1h-2zM1 1h2v1h-2z",
    });
  });

  it("handles quiet zones and rejects empty matrices", () => {
    const { d, size } = qrPathData([
      [false, false, false],
      [false, true, false],
      [false, false, false],
    ]);
    expect(size).toBe(3);
    expect(d).toBe("M1 1h1v1h-1z");
    expect(() => qrPathData([])).toThrow();
  });
});
