import { useRef, type ReactNode } from "react";

import { useScrollTabStop } from "../lib/useScrollTabStop";

/** A scrolling box that becomes a named tab stop when the keyboard needs one to scroll it. */
export function ScrollRegion({
  className,
  labelledBy,
  children,
}: {
  className: string;
  labelledBy: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const isTabStop = useScrollTabStop(ref);
  return (
    <div
      ref={ref}
      className={className}
      {...(isTabStop ? { role: "group", tabIndex: 0, "aria-labelledby": labelledBy } : null)}
    >
      {children}
    </div>
  );
}
