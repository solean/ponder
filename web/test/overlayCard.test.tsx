import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("../src/components/ManaSymbol", () => ({ ManaSymbol: ({ token }: { token: string }) => <span>{token}</span> }));
const { OverlayCopies, OverlayMenuLabel } = await import("../src/components/OverlayCard");

test("spent cards keep their original copy marks without lighting any", () => {
  const spent = renderToStaticMarkup(<OverlayCopies quantity={3} remaining={0} />);
  expect(spent).toContain("0 of 3 copies left");
  expect(spent.match(/<i>/g)).toHaveLength(3);
  expect(spent).not.toContain("is-left");
});

test("unknown and large stacks use an explicit fraction without a variable-width row of marks", () => {
  const unknown = renderToStaticMarkup(<OverlayCopies quantity={4} />);
  expect(unknown).toContain("<strong>—</strong><small>/4</small>");
  expect(unknown).not.toContain("overlay-copies");
  const lands = renderToStaticMarkup(<OverlayCopies quantity={24} remaining={20} />);
  expect(lands).toContain("20 of 24 copies left");
  expect(lands).not.toContain("overlay-copies");
  expect(renderToStaticMarkup(<OverlayMenuLabel title="Lands" total={24} />)).toContain("—<small>/24</small>");
});
