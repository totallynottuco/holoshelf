import type { HololiveMusicPlayerData, HololiveMusicResolvedItem } from "../../shared/contracts";

export type ShuffleAction = "sync" | "restart" | "next" | "previous";

export interface PlaylistShuffle {
  playlistId: string;
  played: ReadonlySet<string>;
  history: string[];
  previous: HololiveMusicResolvedItem | null;
  next: HololiveMusicResolvedItem | null;
  wraps: boolean;
}

// A video can occur more than once, or acquire a different entry ID on refresh.
function playableVideos(items: HololiveMusicResolvedItem[]) {
  const videos = new Map<string, HololiveMusicResolvedItem>();
  for (const item of items) {
    if (item.available && !videos.has(item.youtubeVideoId)) videos.set(item.youtubeVideoId, item);
  }
  return videos;
}

function pick(items: HololiveMusicResolvedItem[], draw: number) {
  return items[Math.floor(draw * items.length)] ?? null;
}

export function startShuffle(items: HololiveMusicResolvedItem[], current: string | null, draw: number) {
  const videos = playableVideos(items);
  if (current && videos.size > 1) videos.delete(current);
  return pick([...videos.values()], draw);
}

// Advance only on confirmed player state. Previewing the next pass must never
// clear this pass's history (e.g. when Repeat All is switched off again).
export function syncPlaylistShuffle(
  prior: PlaylistShuffle | null,
  data: HololiveMusicPlayerData | null,
  action: ShuffleAction,
  draw: number,
  library?: HololiveMusicResolvedItem[]
): PlaylistShuffle | null {
  if (!data?.state.shuffleEnabled) return null;
  const { currentPlaylistId, currentPlaylistItemId, repeatMode } = data.state;
  const fromLibrary = data.state.playbackSourceType === "library" && library;
  const playlist = data.state.playbackSourceType === "playlist" && data.playlists.find(item => item.id === currentPlaylistId);
  const playlistId = fromLibrary ? "library" : playlist && playlist.id;
  if (!playlistId) return null;
  const items = fromLibrary || (playlist && playlist.items) || [];
  const itemId = fromLibrary ? data.state.currentYoutubeVideoId : currentPlaylistItemId;
  const current = items.find(item => item.id === itemId && item.available)?.youtubeVideoId;
  if (!current) return null;

  const videos = playableVideos(items);
  const session = action !== "restart" && prior?.playlistId === playlistId ? prior : null;
  const wrapped = action === "next" && session?.wraps && session.next?.youtubeVideoId === current;
  const same = !wrapped && session?.history.at(-1) === current;
  const played = same ? session.played : new Set(wrapped ? [] : session?.played).add(current);
  let history = session?.history ?? [];
  if (!same) {
    if (wrapped) history = history.slice(-1);
    if (action === "previous") history = history.slice(0, history.lastIndexOf(current));
    history = [...history.filter(id => id !== current), current];
  }
  let previous = null;
  for (let i = history.length - 2; i >= 0 && !previous; i--) {
    previous = videos.get(history[i]) ?? null;
  }

  let choices = [...videos.values()].filter(item => !played.has(item.youtubeVideoId));
  const wraps = !choices.length && repeatMode === "all";
  if (wraps) {
    if (videos.size > 1) videos.delete(current);
    choices = [...videos.values()];
  }
  const pending = same && choices.find(item => item.youtubeVideoId === session.next?.youtubeVideoId);
  return { playlistId, played, history, previous, next: pending || pick(choices, draw), wraps };
}
