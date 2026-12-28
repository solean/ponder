import { useEffect, useRef } from "react";

export type ReplayKeyboardHandlers = {
  /** When false, the listener is detached entirely. Defaults to true. */
  enabled?: boolean;
  onStepBackward: () => void;
  onStepForward: () => void;
  onPrevTurn: () => void;
  onNextTurn: () => void;
  onTogglePlay: () => void;
  onFirst: () => void;
  onLast: () => void;
  /** L shows or hides the play-by-play. */
  onToggleLog?: () => void;
};

/**
 * Whether the focused element handles this key itself. Text fields and
 * selects keep every key; the game tabs keep arrows, Home and End (they rove
 * between games); buttons, checkboxes and links keep Enter, and Space when
 * reached by keyboard, which activate them. Anything else falls through to the replay, so clicking a
 * transport button does not cost the arrow keys.
 */
function targetHandlesKey(
  target: EventTarget | null,
  key: string,
  pointerFocused: Element | null,
): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.closest(
      'textarea, select, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="button"])',
    )
  ) {
    return true;
  }
  const activates = key === " " || key === "Spacebar" || key === "Enter";
  if (target.closest('[role="tab"]')) {
    return activates || key.startsWith("Arrow") || key === "Home" || key === "End";
  }
  if (target.closest('button, a, input, [role="button"]')) {
    // A control clicked with the mouse keeps focus; there Space means
    // play/pause, as in a media player. Reached by keyboard, it activates the
    // control.
    return activates && (key === "Enter" || pointerFocused !== target);
  }
  return false;
}

/**
 * Board-level keyboard transport: ←/→ step, Shift+←/→ jump a turn, Space
 * play/pause, Home/End to the ends. Attaches once and reads the latest handlers
 * from a ref so inline callbacks don't churn the listener.
 */
export function useReplayKeyboard(handlers: ReplayKeyboardHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    // The control the mouse last pressed, until the keyboard moves focus.
    let pointerFocused: Element | null = null;
    function onPointerDown(event: PointerEvent) {
      pointerFocused =
        event.target instanceof Element
          ? event.target.closest('button, a, input, [role="button"]')
          : null;
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Tab") {
        pointerFocused = null;
      }
      const current = handlersRef.current;
      if (current.enabled === false) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (targetHandlesKey(event.target, event.key, pointerFocused)) {
        return;
      }

      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) {
            current.onPrevTurn();
          } else {
            current.onStepBackward();
          }
          break;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) {
            current.onNextTurn();
          } else {
            current.onStepForward();
          }
          break;
        case " ":
        case "Spacebar":
          event.preventDefault();
          current.onTogglePlay();
          break;
        case "Home":
          event.preventDefault();
          current.onFirst();
          break;
        case "End":
          event.preventDefault();
          current.onLast();
          break;
        case "l":
        case "L":
          if (current.onToggleLog) {
            event.preventDefault();
            current.onToggleLog();
          }
          break;
        default:
          break;
      }
    }

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
