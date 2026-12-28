import { expect, test } from "bun:test";

import { parseCurveCardScale } from "../src/lib/curveCardScale";

test("uses the default size when nothing usable is stored", () => {
  expect(parseCurveCardScale(null)).toBe(100);
  expect(parseCurveCardScale("")).toBe(100);
  expect(parseCurveCardScale("large")).toBe(100);
});

test("keeps a stored size within the slider's range", () => {
  expect(parseCurveCardScale("85")).toBe(85);
  expect(parseCurveCardScale("5")).toBe(60);
  expect(parseCurveCardScale("900")).toBe(160);
});
