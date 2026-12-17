import { randomUUID } from "node:crypto";
import type { PlaylistCommit, PlaylistResult } from "../../src/shared/playlistImport";
import type { HololiveCustomSongUpsertRequest } from "../../src/shared/ipc";
import type { DatabaseService } from "./database";

type Marker = { marker_key: string; marker: string; created_at: string; updated_at: string; favorite_position: number | null };
type List = { id: string; name: string; updated_at: string };

function markers(db: DatabaseService) {
  return new Map(db.select<Marker>("SELECT * FROM hololive_music_marker_keys").map(row => [row.marker_key, row]));
}

function recordingKeys(db: DatabaseService) {
  return new Map(db.select<{id:string; key:string}>(
    "SELECT youtube_video_id id, recording_key key FROM hololive_music_videos WHERE recording_key IS NOT NULL"
  ).map(row => [row.id, row.key]));
}

function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error("The library changed. Scan again to review your selections.");
}

// Recheck under the same transaction that writes the selected tracks. Never
// reassign an existing catalog item, edit a custom video, or restore an exclusion.
export function savePlaylistImport(db: DatabaseService, input: PlaylistCommit, ids: string[],
  custom: Map<string, HololiveCustomSongUpsertRequest>, total: number, failed: string[], source?:string): PlaylistResult {
  const now = new Date().toISOString();
  const playlists = [...new Set(input.playlists)];
  const newName = input.newName.trim();
  const result: PlaylistResult = {added:0, favorites:0, custom:custom.size, skipped:total, failed, playlists};
  if (!playlists.length && !newName && !input.favorites) throw new Error("Choose a destination.");
  if (!ids.length) return result;
  const before = markers(db);
  const originalKeys = recordingKeys(db);
  const originalLists = new Map(db.select<List>("SELECT id,name,updated_at FROM hololive_music_playlists").map(r => [r.id,r]));
  const additions = new Map<string,string[]>();
  const changed = new Set<string>();
  const customIds = JSON.stringify([...custom.keys()]);
  const getCustomState = () => JSON.stringify(db.select(
    "SELECT v.youtube_video_id,v.updated_at,v.source_kind,t.updated_at AS tracked,t.notes,t.rating,t.status,s.view_count,s.fetched_at " +
    "FROM hololive_music_videos v JOIN tracked_entries t ON t.item_id=v.item_id " +
    "LEFT JOIN hololive_music_video_stats s USING(youtube_video_id) WHERE v.youtube_video_id IN (SELECT value FROM json_each(?)) ORDER BY 1",
    [customIds]));
  let created = "";
  db.transaction(() => {
    for (const id of playlists) ensure(originalLists.has(id));
    for (const [id, song] of custom) {
      ensure(!db.select("SELECT 1 FROM hololive_music_videos WHERE youtube_video_id=? UNION ALL SELECT 1 FROM hololive_music_exclusions WHERE youtube_video_id=? " +
        "UNION ALL SELECT 1 FROM catalog_items WHERE id=? UNION ALL SELECT 1 FROM source_refs WHERE source_id='youtube' AND source_key=? " +
        "UNION ALL SELECT 1 FROM hololive_music_video_stats WHERE youtube_video_id=?", [id,id,"youtube:"+id,id,id]).length);
      db.upsertHololiveCustomSong(song);
      changed.add(id);
    }
    const library = new Map(db.listHololiveMusicRows({}, true).map(row => [row.youtubeVideoId,row]));
    for (const id of ids) ensure(library.has(id));
    if (newName) {
      created = db.insertMusicPlaylist(newName);
      if (source) db.run("INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)", ["internal.youtubePlaylist."+created,source,now]);
      playlists.unshift(created);
    }
    for (const list of playlists) {
      const existing = db.select<{youtube_video_id:string;position:number}>(
        "SELECT youtube_video_id,position FROM hololive_music_playlist_items WHERE playlist_id=? ORDER BY position",[list]);
      const seen = new Set(existing.map(i => i.youtube_video_id));
      let position = (existing.at(-1)?.position ?? -1) + 1;
      const inserted: string[] = [];
      for (const id of ids) {
        if (seen.has(id)) continue;
        const song = library.get(id)!;
        const item = randomUUID();
        db.run("INSERT INTO hololive_music_playlist_items (id,playlist_id,youtube_video_id,title_snapshot,source_url_snapshot,position,added_at) VALUES (?,?,?,?,?,?,?)",
          [item,list,id,song.songName || song.title,song.youtubeUrl,position++,now]);
        inserted.push(item);
        changed.add(id);
      }
      if (inserted.length) {
        additions.set(list,inserted);
        db.run("UPDATE hololive_music_playlists SET updated_at=? WHERE id=?", [now,list]);
      }
    }
    if (input.favorites) {
      // Unpositioned Favorites sort newest first. Keep existing manual positions.
      const start = Date.now();
      for (const id of ids) {
        if (library.get(id)!.marker === "favorite") continue;
        db.setHololiveMusicMarker({youtubeVideoId:id,marker:"favorite"}, new Date(start - result.favorites).toISOString());
        changed.add(id);
        result.favorites++;
      }
    }
  });
  result.added = changed.size;
  result.skipped = total - changed.size;
  if (!changed.size) return result;

  // Journal only the changed marker keys. Adding a different recording may
  // have migrated a legacy shared rating on its existing counterpart.
  const after = markers(db);
  const touched = [...new Set([...before.keys(), ...after.keys()])].filter(key =>
    JSON.stringify(before.get(key)) !== JSON.stringify(after.get(key)));
  const split = [...recordingKeys(db)].filter(([id]) => !originalKeys.has(id) && !custom.has(id));
  const savedCustom = getCustomState();
  const guard = (ok: unknown) => {
    if (!ok) throw new Error("An imported song or playlist has changed. Undo stopped to protect your edits.");
  };
  result.undoToken = db.registerHololiveUndoAction("playlist-import", "Undo import", () => {
    const current = markers(db);
    guard(savedCustom === getCustomState());
    for (const [, key] of split) {
      guard(JSON.stringify(current.get(key)) === JSON.stringify(after.get(key)));
    }
    for (const key of touched) {
      guard(JSON.stringify(current.get(key)) === JSON.stringify(after.get(key)));
      const original = before.get(key);
      if (!original) db.run("DELETE FROM hololive_music_marker_keys WHERE marker_key=?",[key]);
      else db.run("INSERT OR REPLACE INTO hololive_music_marker_keys (marker_key,marker,created_at,updated_at,favorite_position) VALUES (?,?,?,?,?)",
        [key,original.marker,original.created_at,original.updated_at,original.favorite_position]);
    }
    for (const [list,items] of additions) {
      guard(db.select("SELECT 1 FROM hololive_music_playlists WHERE id=? AND updated_at=?", [list,now]).length);
      db.run("DELETE FROM hololive_music_playlist_items WHERE playlist_id=? AND id IN (SELECT value FROM json_each(?))",
        [list,JSON.stringify(items)]);
      if (list === created) {
        guard(!db.select("SELECT 1 FROM hololive_music_playlist_items WHERE playlist_id=?",[list]).length);
        db.run("DELETE FROM hololive_music_playlists WHERE id=?",[list]);
        db.run("DELETE FROM settings WHERE key=?",["internal.youtubePlaylist."+list]);
      } else db.run("UPDATE hololive_music_playlists SET updated_at=? WHERE id=?", [originalLists.get(list)!.updated_at,list]);
    }
    for (const id of custom.keys()) {
      guard(!db.hasHololiveMusicPersonalReferences(id));
      db.run("DELETE FROM hololive_music_video_stats WHERE youtube_video_id=?", [id]);
      db.run("DELETE FROM catalog_items WHERE id=?", ["youtube:"+id]);
    }
    for (const [id,key] of split) {
      db.run("UPDATE hololive_music_videos SET recording_key=NULL WHERE youtube_video_id=? AND recording_key=?", [id,key]);
    }
  }).undoToken;
  return result;
}
