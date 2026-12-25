import { describe, expect, test } from "bun:test";
import { overlayListFit } from "../src/lib/overlayListFit";

const fit = (rows: number, room: number, maxColumns = 2, row = 32) =>
  overlayListFit({ rows, naturalHeight: rows * row, room, minRowHeight: 13, maxColumns });

describe("overlay list fit", () => {
  test("leaves a list that fits alone", () => {
    expect(fit(24, 768)).toBeNull();
    expect(fit(16, 900)).toBeNull();
    expect(fit(0, 10)).toBeNull();
  });
  test("shrinks rows into one column while they stay legible", () => {
    expect(fit(24, 506)).toEqual({ columns: 1, rowsPerColumn: 24, rowHeight: 21 });
    expect(fit(30, 390)).toEqual({ columns: 1, rowsPerColumn: 30, rowHeight: 13 });
  });
  test("wraps into columns once rows would be too short, up to the limit", () => {
    expect(fit(30, 380)).toEqual({ columns: 2, rowsPerColumn: 15, rowHeight: 25.3 });
    expect(fit(61, 380, 3)).toEqual({ columns: 3, rowsPerColumn: 21, rowHeight: 18 });
    expect(fit(61, 380, 1)?.columns).toBe(1);
  });
  test("never overflows the room, drops a row or grows a row", () => {
    for (let rows = 1; rows <= 100; rows++) {
      for (let room = 50; room <= 1400; room += 37) {
        const result = fit(rows, room, 3);
        if (!result) { expect(rows * 32).toBeLessThanOrEqual(room); continue; }
        expect(result.rowsPerColumn * result.rowHeight).toBeLessThanOrEqual(room + 1e-6);
        expect(result.rowsPerColumn * result.columns).toBeGreaterThanOrEqual(rows);
        expect(result.rowHeight).toBeLessThanOrEqual(32);
      }
    }
  });
});
