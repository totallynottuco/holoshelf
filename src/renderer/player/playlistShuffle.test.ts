import { describe, expect, it } from "vitest";
import type { HololiveMusicPlayerData, HololiveMusicResolvedItem } from "../../shared/contracts";
import { startShuffle, syncPlaylistShuffle, type PlaylistShuffle } from "./playlistShuffle";

function tracks(ids: string[]): HololiveMusicResolvedItem[] {
  return ids.map((youtubeVideoId, position) => ({
    id: "row-" + position, youtubeVideoId, position, available: true, addedAt: "", music: null
  }));
}

function player(items: HololiveMusicResolvedItem[], current: HololiveMusicResolvedItem, id = "mix"): HololiveMusicPlayerData {
  return {
    playlists: [{ id, items, itemCount: items.length, name: id, createdAt: "", updatedAt: "", position: 0 }],
    queue: [], currentItem: current,
    state: {
      playbackSourceType: "playlist", currentPlaylistId: id, currentPlaylistItemId: current.id,
      currentYoutubeVideoId: current.youtubeVideoId, shuffleEnabled: true, autoplayEnabled: true,
      repeatMode: "off", updatedAt: ""
    }
  };
}

describe("playlist shuffle", () => {
  it("shuffles a full library selection without repeats and restarts independently of playlists",()=>{
    const items=tracks(Array.from({length:137},(_,i)=>String(i))).map(t=>({...t,id:t.youtubeVideoId}));
    const data=player(items,items[0]);
    data.state.playbackSourceType="library";
    data.state.currentPlaylistId=null;
    data.state.currentPlaylistItemId=null;
    data.playlists=[];
    const heard=new Set<string>();
    let session:PlaylistShuffle|null=null;
    for(let i=0;i<items.length;i++){
      const current:string=session?.next?.youtubeVideoId ?? "0";
      data.state.currentYoutubeVideoId=current;
      expect(heard.has(current)).toBe(false);
      heard.add(current);
      session=syncPlaylistShuffle(session,data,"next",0.75,items);
    }
    expect(heard.size).toBe(items.length);
    expect(session?.next).toBeNull();
    expect(syncPlaylistShuffle(session,data,"restart",0,items)?.played.size).toBe(1);
    expect(syncPlaylistShuffle(session,data,"sync",0)).toBeNull();
  });
  it.each([2, 5, 100])("visits all %i distinct videos exactly once per pass, including at wraparound", size => {
    const ids = Array.from({ length: size }, (_, i) => String(i));
    const songs = tracks([...ids, ids[0], "unavailable"]);
    songs.at(-1)!.available = false;
    let current = startShuffle(songs, null, 0.99)!;
    let session: PlaylistShuffle | null = null;
    for (let pass = 0; pass < 5; pass++) {
      const heard = new Set<string>();
      for (let i = 0; i < size; i++) {
        const data = player(songs, current);
        data.state.repeatMode = "all";
        session = syncPlaylistShuffle(session, data, "next", pass % 2 ? 0 : 0.99)!;
        expect(session.wraps).toBe(i === size - 1);
        expect(session.next!.youtubeVideoId).not.toBe(current.youtubeVideoId);
        heard.add(current.youtubeVideoId);
        current = session.next!;
      }
      expect(heard).toEqual(new Set(ids));
    }
  });

  it("keeps history and preview on refresh and reorder, and picks up newly playable songs", () => {
    const songs = tracks(["a", "b", "c", "d"]);
    songs[3].available = false;
    const first = syncPlaylistShuffle(null, player(songs, songs[0]), "sync", 0)!;
    const reordered = [songs[2], songs[1], songs[0], songs[3]];
    const second = syncPlaylistShuffle(first, player(reordered, songs[0]), "sync", 0)!;
    expect(second.next).toBe(songs[1]);
    const removed = syncPlaylistShuffle(second, player([songs[2], songs[0]], songs[0]), "sync", 0)!;
    expect(removed.next).toBe(songs[2]);
    const last = syncPlaylistShuffle(removed, player([songs[0], songs[2]], songs[2]), "next", 0)!;
    expect(last.next).toBeNull();
    const refreshed = tracks(["c", "a", "d"]);
    expect(syncPlaylistShuffle(last, player(refreshed, refreshed[0]), "sync", 0)?.next).toBe(refreshed[2]);
  });

  it("resets on a new shuffle or source and counts the current track when enabling shuffle", () => {
    const songs = tracks(["a", "b", "c"]);
    const prior = syncPlaylistShuffle(null, player(songs, songs[0]), "sync", 0)!;
    const selected = syncPlaylistShuffle(prior, player(songs, songs[2]), "sync", 0)!;
    expect(selected.next).toBe(songs[1]);
    expect(selected.previous).toBe(songs[0]);
    const back = syncPlaylistShuffle(selected, player(songs, songs[0]), "previous", 0)!;
    expect(back.previous).toBeNull();
    expect(back.next).toBe(songs[1]);
    const current = player(songs, songs[2]);
    expect(syncPlaylistShuffle(selected, current, "restart", 0)?.next).toBe(songs[0]);
    expect(syncPlaylistShuffle(selected, player(songs, songs[2], "favorites"), "sync", 0)?.next).toBe(songs[0]);
    current.state.shuffleEnabled = false;
    expect(syncPlaylistShuffle(selected, current, "sync", 0)).toBeNull();
    current.state.shuffleEnabled = true;
    expect(syncPlaylistShuffle(null, current, "sync", 0)?.played).toEqual(new Set(["c"]));
    for (const source of ["library", "queue"] as const) {
      current.state.playbackSourceType = source;
      expect(syncPlaylistShuffle(selected, current, "sync", 0)).toBeNull();
    }
  });

  it("only resets when the next loop starts, never on a repeat mode change", () => {
    const songs = tracks(["a", "b"]);
    const first = syncPlaylistShuffle(null, player(songs, songs[0]), "restart", 0)!;
    const last = player(songs, songs[1]);
    const finished = syncPlaylistShuffle(first, last, "next", 0)!;
    expect(finished.next).toBeNull();
    last.state.repeatMode = "all";
    const preview = syncPlaylistShuffle(finished, last, "sync", 0)!;
    expect(preview.next).toBe(songs[0]);
    for (const mode of ["one", "off"] as const) {
      last.state.repeatMode = mode;
      expect(syncPlaylistShuffle(preview, last, "sync", 0)?.next).toBeNull();
    }
  });

  it("handles no playable songs and a one-song playlist without retrying random draws", () => {
    expect(startShuffle([], null, 0)).toBeNull();
    const songs = tracks(["a", "b"]);
    expect(startShuffle(songs, "a", 0)).toBe(songs[1]);
    songs[1].available = false;
    const data = player(songs, songs[0]);
    expect(startShuffle(songs, "a", 0)).toBe(songs[0]);
    expect(syncPlaylistShuffle(null, data, "restart", 0)?.next).toBeNull();
    data.state.repeatMode = "all";
    expect(syncPlaylistShuffle(null, data, "restart", 0)?.next).toBe(songs[0]);
    songs[0].available = false;
    expect(startShuffle(songs, "a", 0)).toBeNull();
    expect(syncPlaylistShuffle(null, data, "sync", 0)).toBeNull();
  });
});
