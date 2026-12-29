import { expect, test } from "bun:test";
import { overlayFlyoutPosition } from "../src/lib/overlayFlyout";

const deck = { left: 0, top: 0, right: 288, bottom: 500 };
const lands = { left: 1, top: 460, right: 144, bottom: 499 };
const sideboard = { ...lands, left: 144, right: 287 };
const mana = { left: 180, top: 650, right: 600, bottom: 682 };
const size = { width: 288, height: 150 };

test("both menus prefer an exact fit below even when there is more space above", () => {
  for (const trigger of [lands, sideboard]) {
    expect(overlayFlyoutPosition(deck, trigger, size, mana, 840)).toEqual({
      side: "below", left: 0, top: 500, maxHeight: 150,
    });
  }
});

test("the mana strip only limits a flyout that would intersect it", () => {
  const taller = { ...size, height: 200 };
  expect(overlayFlyoutPosition(deck, lands, taller, mana, 840)).toEqual({
    side: "right", left: 288, top: 450, maxHeight: 200,
  });
  expect(overlayFlyoutPosition(deck, lands, taller, undefined, 840).side).toBe("below");
  expect(overlayFlyoutPosition(deck, lands, taller, { ...mana, left: 310 }, 840).side).toBe("below");
  expect(overlayFlyoutPosition(deck, lands, taller, { ...mana, right: 260 }, 840).top).toBe(460);
});

test("an oversized side list gets the full height above mana for row fitting", () => {
  expect(overlayFlyoutPosition(deck, sideboard, { ...size, height: 900 }, mana, 840)).toEqual({
    side: "right", left: 288, top: 0, maxHeight: 650,
  });
});

test("a multi-column deck keeps the below flyout aligned with its trigger", () => {
  const wide = { ...deck, right: 576 };
  const right = { ...sideboard, left: 288, right: 575 };
  expect(overlayFlyoutPosition(wide, right, size, undefined, 800).left).toBeCloseTo(287.5);
  expect(overlayFlyoutPosition(wide, right, size, undefined, 600).left).toBe(576);
});
