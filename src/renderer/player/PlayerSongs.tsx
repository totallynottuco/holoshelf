import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from "@dnd-kit/core";
import {
  sortableKeyboardCoordinates,
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CirclePlus, Ellipsis, GripVertical, Heart, ListMusic, ListStart, Music2, Play, X } from "lucide-react";
import type { HololiveMusicMarker, HololiveMusicPlaylist, HololiveMusicResolvedItem, HololiveMusicRow } from "../../shared/contracts";
import { hololiveMusicMetaParts, hololiveMusicRowTitle, hololiveResolvedItemTitle } from "../components/HololiveMusicText";
import { MusicMarkerIcon, musicMarkerLabel } from "../components/HololiveMusicMarker";
import { HololiveMusicMarkerMenu } from "../components/HololiveMusicMarkerMenu";
import { HololivePlaylistMenu } from "../components/HololivePlaylistMenu";
import { useDismissableLayer } from "../lib/useDismissableLayer";
import { useHololiveActionToast } from "../components/HololiveActionToast";

export function thumbnail(id: string) {
  return "https://i.ytimg.com/vi/" + encodeURIComponent(id) + "/mqdefault.jpg";
}

export function Cover({ id, active = false }: { id: string; active?: boolean }) {
  return (
    <span className="hs-cover" aria-hidden="true">
      <Music2 size={16} />
      <img key={id} loading="lazy" decoding="async" draggable={false} alt="" src={thumbnail(id)}
        onError={event => { event.currentTarget.hidden = true; }} />
      {active && <span className="hs-signal"><i /><i /><i /><i /></span>}
    </span>
  );
}

export function PlaylistArt({ playlist }: { playlist: HololiveMusicPlaylist }) {
  const covers = playlist.items?.filter(item => item.available).slice(0, 4) ?? [];
  return (
    <span className={"hs-art" + (playlist.systemId ? " system" : "")} aria-hidden="true">
      {playlist.systemId ? <Heart size={21} fill="currentColor" /> :
        covers.length > 0 ? covers.map(item => <Cover key={item.id} id={item.youtubeVideoId} />) : <ListMusic size={20} />}
    </span>
  );
}

// Native top-layer positioning keeps menus clear of the scrollable list and the fixed iframe.
export function PlayerPopover({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismissableLayer({ enabled: true, ref, onDismiss: onClose,
    ignorePointerDown: target => !!ref.current?.previousElementSibling?.contains(target) });
  useLayoutEffect(() => {
    const menu = ref.current!;
    const button = menu.previousElementSibling!;
    function place() {
      const rect = button.getBoundingClientRect();
      const top = rect.bottom + 5 + menu.offsetHeight <= window.innerHeight - 8
        ? rect.bottom + 5 : rect.top - menu.offsetHeight - 5;
      menu.style.left = Math.max(8, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)) + "px";
      menu.style.top = Math.max(8, top) + "px";
    }
    menu.showPopover();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener("resize", place);
    function scroll(event: Event) {
      if (event.target instanceof Node && !menu.contains(event.target)) onClose();
    }
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      observer.disconnect();
      menu.hidePopover();
    };
  }, []);
  return <div ref={ref} popover="manual" className="hs-floating">{children}</div>;
}

export interface SongActions {
  playlists: HololiveMusicPlaylist[];
  onPlaylistAdd: (row: HololiveMusicRow, playlistId: string) => Promise<void>;
  onMarkerChange: (row: HololiveMusicRow, marker: HololiveMusicMarker | null) => Promise<void>;
  onExclude: (row: HololiveMusicRow) => Promise<void>;
}

export function TrackButtons({ row, actions, now = false, onNext, children }: {
  row: HololiveMusicRow;
  actions: SongActions;
  now?: boolean;
  onNext?: () => void;
  children?: ReactNode;
}) {
  const { showToast } = useHololiveActionToast();
  const [open, setOpen] = useState<"marker" | "playlist" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const close = () => { setOpen(null); setConfirm(false); };
  const title = hololiveMusicRowTitle(row);
  const favorite = row.marker === "favorite";
  async function run(work: () => Promise<void>) {
    setPending(true);
    try {
      await work();
      close();
    } catch (error) {
      showToast({ message: "Could not update song", detail: error instanceof Error ? error.message : "Try again.", tone: "error" });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="hs-track-actions">
      {now && <button type="button" className="hs-fav" aria-pressed={favorite} disabled={pending}
        aria-label={favorite ? "Remove from Favorites" : "Add to Favorites"}
        onClick={() => void run(() => actions.onMarkerChange(row, favorite ? null : "favorite"))}>
        <Heart fill={favorite ? "currentColor" : "none"} />
      </button>}
      {!now && children}
      <button type="button" aria-label={"Add " + title + " to playlist"} aria-expanded={open === "playlist"}
        disabled={pending || !actions.playlists.length} title={actions.playlists.length ? "Add to playlist" : "Create a playlist first"}
        onClick={() => setOpen(open === "playlist" ? null : "playlist")}>
        {now ? <CirclePlus /> : <ListMusic />}
      </button>
      {open === "playlist" && <PlayerPopover onClose={close}>
        <HololivePlaylistMenu className="hs-list-picker" ariaLabel={"Choose playlist for " + title} disabled={pending}
          playlists={actions.playlists} youtubeVideoId={row.youtubeVideoId}
          onSelect={id => void run(() => actions.onPlaylistAdd(row, id))} />
      </PlayerPopover>}
      {now && children}
      <button type="button" aria-label={musicMarkerLabel(row.marker) + " marker for " + title} disabled={pending}
        className={"hololive-song-marker-button " + (row.marker ?? "unmarked")} aria-expanded={open === "marker"}
        onClick={() => open === "marker" ? close() : setOpen("marker")}>
        {now || !row.marker ? <Ellipsis /> : <MusicMarkerIcon marker={row.marker} />}
      </button>
      {open === "marker" && <PlayerPopover onClose={close}>
        {onNext && !confirm && <button type="button" className="hs-menu-item" onClick={() => { close(); onNext(); }}><ListStart />Play next</button>}
        <HololiveMusicMarkerMenu className="hs-marker-picker" ariaLabel={"Set marker for " + title}
          confirmAriaLabel={"Confirm exclusion for " + title} confirmingExclude={confirm}
          marker={row.marker} disabled={pending} onConfirmingExcludeChange={setConfirm}
          onSetMarker={marker => void run(() => actions.onMarkerChange(row, marker))}
          onExclude={() => void run(() => actions.onExclude(row))} />
      </PlayerPopover>}
    </div>
  );
}

export function SongLabel({ row, fallback }: { row?: HololiveMusicRow | null; fallback?: string }) {
  const parts = hololiveMusicMetaParts(row);
  const title = hololiveMusicRowTitle(row, fallback);
  return (
    <>
      <span className="hs-song-label">
        <strong title={title}>{title}</strong>
        <small>{row?.sourceKind === "user" && !row.catalogMatch && <em>Custom</em>}{parts?.channelName || "Unavailable"}</small>
      </span>
      <span className="hs-song-details">{parts?.date}<small>{parts?.views}</small></span>
      <span className="hs-duration" title={[parts?.date, parts?.views].filter(Boolean).join(" · ")}>{parts?.duration}</span>
    </>
  );
}

interface ListProps {
  items: HololiveMusicResolvedItem[];
  currentItemId?: string | null;
  activeVideoId?: string | null;
  emptyText: string;
  onSelect: (item: HololiveMusicResolvedItem) => void;
  onRemove?: (item: HololiveMusicResolvedItem) => void;
  onReorder: (itemIds: string[]) => void;
  onPlayNow: (item: HololiveMusicResolvedItem) => void;
  actions: SongActions;
}

export function SongItemList({items, activeVideoId, currentItemId, emptyText, onReorder, ...props}: ListProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  function handleDragEnd(event: DragEndEvent) {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId || activeId === overId) {
      return;
    }

    const oldIndex = items.findIndex((item) => item.id === activeId);
    const newIndex = items.findIndex((item) => item.id === overId);
    if (oldIndex < 0 || newIndex < 0) {
      return;
    }

    const nextItems = arrayMove(items, oldIndex, newIndex);
    const nextIds = nextItems.map((item) => item.id);
    if (nextIds.every((id, index) => id === items[index]?.id)) {
      return;
    }
    onReorder(nextIds);
  }

  if (items.length === 0) {
    return <p className="hololive-player-empty">{emptyText}</p>;
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
        <ul className="hololive-player-song-list">
          {items.map(item =>
            <SortableSong key={item.id} {...props} item={item}
              active={currentItemId ? currentItemId === item.id : item.youtubeVideoId === activeVideoId} />
          )}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableSong({ item, active, onPlayNow, onSelect, onRemove, actions }:
  Pick<ListProps, "onPlayNow" | "onSelect" | "onRemove" | "actions"> & { item: HololiveMusicResolvedItem; active: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const title = hololiveResolvedItemTitle(item);
  return (
    <li ref={setNodeRef} className={["hs-track", active && "active", isDragging && "dragging"].filter(Boolean).join(" ")}
      style={{ transform: CSS.Transform.toString(transform), transition }}>
      <button type="button" className="hololive-song-drag-handle" ref={setActivatorNodeRef} title="Drag to reorder"
        aria-label={"Drag " + title + " to reorder"} {...attributes} {...listeners}><GripVertical /></button>
      <button type="button" className="hs-start" disabled={!item.available} onClick={() => onPlayNow(item)} title="Play now" aria-label={"Play " + title}>
        <Cover id={item.youtubeVideoId} active={active} /><Play fill="currentColor" />
      </button>
      <button type="button" className="hololive-player-song-main" disabled={!item.available} onClick={() => onSelect(item)}
        aria-label={"Load " + title} title="Load without playing">
        <SongLabel row={item.music} fallback={title} />
      </button>
      {item.available && item.music && <TrackButtons actions={actions} row={item.music} />}
      {onRemove && <button type="button" onClick={() => onRemove(item)} title="Remove" aria-label={"Remove " + title}><X /></button>}
    </li>
  );
}
