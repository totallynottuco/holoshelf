import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactElement } from "react";
import type { PlayerLayout } from "./PlayerTransport";

const SIDE_KEY = "hololive.player.splitRatio";
const DOCK_KEY = "hololive.player.dockHeight";
const DEFAULT_SIDE = 1.31 / 2.31;
const MIN_DOCK = 92;
const DOCK_PADDING = 24;
const VIDEO_DOCK = 200 + DOCK_PADDING;
const MIN_LIBRARY = 320;
// Keep space for transport controls and the three horizontal gutters beside a 16:9 video.
const DOCK_CONTROLS = 520;

function readSize(key: string, limit = Infinity) {
  try {
    const value = Number(localStorage.getItem(key));
    if (value > 0 && value < limit) return value;
  } catch {
    // Resizing also works when local storage is unavailable.
  }
  return null;
}

// Keep drag updates local so the song lists and playback controls don't re-render on each move.
export function PlayerSplit({ layout, children }: { layout: PlayerLayout; children: [ReactElement, ReactElement] }) {
  const grid = useRef<HTMLDivElement>(null);
  const [{ width, height }, setBounds] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [sideRatio, setSideRatio] = useState(() => readSize(SIDE_KEY, 1) ?? DEFAULT_SIDE);
  // A compact bar keeps its height when the window moves to a taller display.
  const [dockHeight, setDockHeight] = useState(() => readSize(DOCK_KEY));
  const [legacyRatio] = useState(() => readSize("hololive.player.dockRatio", 1));
  const [drag, setDrag] = useState<{ id: number; offset: number; size: number } | null>(null);
  const docked = layout === "browse";
  const extent = docked ? height : width;
  const min = docked ? MIN_DOCK : Math.min(400, width / 2);
  const max = docked
    ? Math.max(min, Math.min(height - MIN_LIBRARY, (width - DOCK_CONTROLS) * 9 / 16 + DOCK_PADDING))
    : Math.max(width - 392, width / 2);
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  // Replace the former minimum and default with the compact bar, preserving larger custom docks.
  const legacyHeight = legacyRatio && legacyRatio !== 1 / 3 ? Math.round(height * legacyRatio) : 0;
  const preferredHeight = dockHeight ?? (legacyHeight > VIDEO_DOCK ? legacyHeight : MIN_DOCK);
  const saved = clamp(docked ? preferredHeight : width * sideRatio);
  const size = clamp(drag?.size ?? saved);
  const percent = (value: number) => Math.round(value / extent * 100);
  const position = (event: PointerEvent) => docked ? -event.clientY : event.clientX;

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width > 0 && height > 0) setBounds({ width, height });
    });
    observer.observe(grid.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const cancel = () => setDrag(null);
    cancel();
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [layout]);

  function commit(pixels: number) {
    const value = docked ? Math.round(pixels) : pixels / width;
    if (docked) setDockHeight(value);
    else setSideRatio(value);
    try {
      localStorage.setItem(docked ? DOCK_KEY : SIDE_KEY, String(value));
    } catch {
      // Keep the current session's layout.
    }
  }

  const reset = () => commit(docked ? MIN_DOCK : width * DEFAULT_SIDE);
  return (
    <div className="hololive-player-grid" ref={grid} data-resizing={!!drag}
      data-compact={docked && size < VIDEO_DOCK}
      style={{ "--hs-player-size": size + "px" } as CSSProperties}>
      {children[0]}
      <div className="hs-divider" role="separator" tabIndex={0} hidden={layout === "watch"}
        aria-label={docked ? "Player height" : "Player width"}
        aria-orientation={docked ? "horizontal" : "vertical"} aria-controls="hs-video-pane"
        aria-valuemin={percent(min)} aria-valuemax={percent(max)} aria-valuenow={percent(size)}
        aria-valuetext={docked ? Math.round(size) + " pixels" : percent(size) + "%"}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || drag) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ id: event.pointerId, offset: position(event) - size, size });
        }}
        onPointerMove={event => {
          if (event.pointerId === drag?.id) setDrag({ ...drag, size: clamp(position(event) - drag.offset) });
        }}
        onPointerUp={event => {
          if (event.pointerId !== drag?.id) return;
          const final = clamp(position(event) - drag.offset);
          if (Math.abs(final - saved) > 0.5) commit(final);
          setDrag(null);
        }}
        onLostPointerCapture={event => {
          if (event.pointerId === drag?.id) setDrag(null);
        }}
        onDoubleClick={reset}
        onKeyDown={event => {
          if (drag) {
            if (event.key === "Escape") {
              event.preventDefault();
              setDrag(null);
              if (event.currentTarget.hasPointerCapture(drag.id)) event.currentTarget.releasePointerCapture(drag.id);
            }
            return;
          }
          const step = extent * (event.shiftKey ? 0.05 : 0.01);
          switch (event.key) {
            case docked ? "ArrowDown" : "ArrowLeft": commit(clamp(size - step)); break;
            case docked ? "ArrowUp" : "ArrowRight": commit(clamp(size + step)); break;
            case "Home": commit(min); break;
            case "End": commit(max); break;
            case "Enter": reset(); break;
            default: return;
          }
          event.preventDefault();
        }}
      />
      {children[1]}
    </div>
  );
}
