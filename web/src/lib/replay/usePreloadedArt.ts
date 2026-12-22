import { useEffect, useRef } from "react";
import type { CardPreview } from "../cardPreviews";

/**
 * Loads and decodes a match's card art ahead of time, so changing step or game
 * never shows blank cards. The images are held for as long as the replay is
 * open, which keeps them in the browser's memory cache.
 */
export function usePreloadedArt(previews: ReadonlyMap<number, CardPreview | null>): void {
  const heldRef = useRef(new Map<string, HTMLImageElement>());

  useEffect(() => {
    if (typeof Image === "undefined") return;
    for (const preview of previews.values()) {
      const url = preview?.imageUrl;
      if (!url || heldRef.current.has(url)) continue;
      const image = new Image();
      image.decoding = "async";
      image.fetchPriority = "low";
      image.src = url;
      heldRef.current.set(url, image);
      // A card that fails to load shows the same way it would on the board.
      image.decode?.().catch(() => {});
    }
  }, [previews]);
}
