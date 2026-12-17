import type { HololiveMusicRow } from "../../src/shared/contracts";
import type { ImportCandidate, ImportEntry, ImportVideo } from "../../src/shared/playlistImport";
import { buildHololiveMusicSongKey, buildNormalizedHololiveMusicKey as normalize, hasHololiveLowPriorityVersionMarker } from "../../src/modules/hololive/music/classification";
import { buildDuplicateTitleCore } from "../../src/modules/hololive/music/cleanup";
import { isExcludedHolodexChannelId } from "../../src/modules/hololive/music/types";
import type { DatabaseService } from "./database";

const mirrorReasons = new Set(["topic_duplicate_of_non_topic", "canonical_topic_duplicate_of_non_topic",
  "topic_duplicate_without_non_topic", "official_audio_duplicate_of_mv", "known_duplicate_of_official"]);
const edition = (title: string) => hasHololiveLowPriorityVersionMarker(title) ||
  /\b(live|version|ver|remix|mix|acoustic|piano|solo|take|concert|cover|arrange|repaint|instrumental|tour)\b|ライブ|アレンジ|弾き語り/iu.test(title);

function aliases(title: string, channel: string) {
  // The text after a slash in an upload title is often the performer. Using
  // every segment as an alias would match the artist's whole discography.
  const core = buildDuplicateTitleCore(title, {channelName:channel});
  return new Set([core, buildHololiveMusicSongKey({title:core}), normalize(title)].filter(key =>
      key && key !== normalize(channel) && !/^(?:official|mv|cover|music video|original song)$/i.test(key)));
}

function candidate(row: HololiveMusicRow): ImportCandidate {
  return { id: row.youtubeVideoId, title: row.title, channel: row.channelName, duration: row.durationSeconds ?? null,
    marker: row.marker ?? null, custom: row.sourceKind === "user" && !row.catalogMatch };
}

export function playlistIndex(db: DatabaseService) {
  const rows = db.listHololiveMusicRows({}, true);
  const byId = new Map(rows.map(row => [row.youtubeVideoId, row]));
  const excluded = new Set(db.select<{id: string}>("SELECT youtube_video_id id FROM hololive_music_exclusions").map(r => r.id));
  const stored = new Set(db.select<{id: string}>("SELECT youtube_video_id id FROM hololive_music_videos").map(r => r.id));
  const links = new Map(db.select<{id:string; target:string}>(
    "SELECT youtube_video_id id, catalog_video_id target FROM hololive_music_catalog_links WHERE youtube_video_id != catalog_video_id"
  ).map(row => [row.id, row.target]));
  const reports = new Map(db.select<{id:string; target:string; reason:string; title:string}>(
    "SELECT removed_youtube_video_id id, kept_youtube_video_id target, reason, removed_title title FROM hololive_music_duplicate_removals WHERE kept_youtube_video_id != ''"
  ).map(r => [r.id, r]));
  const owners = new Map<string,string[]>();
  const artistNames = new Map<string,string[]>();
  for (const idol of db.listHololiveIdols()) {
    if (idol.youtubeChannelId) owners.set(idol.youtubeChannelId,[...owners.get(idol.youtubeChannelId) ?? [], idol.id]);
    const key = normalize(idol.displayName);
    artistNames.set(key,[...artistNames.get(key) ?? [],idol.id]);
  }
  const names = new Map<string, Set<HololiveMusicRow>>();
  for (const row of rows) {
    const keys = aliases(row.title, row.channelName);
    if (row.songName && row.songName !== row.title) {
      for (const song of row.songName.split(/\s+[/／]\s+/u)) {
        for (const key of aliases(song, row.channelName)) if (!artistNames.has(key)) keys.add(key);
      }
    }
    for (const key of keys) {
      if (!names.has(key)) names.set(key, new Set());
      names.get(key)!.add(row);
    }
  }
  function local(id: string): ImportVideo | undefined {
    const row = byId.get(id) ?? byId.get(links.get(id) ?? "");
    if (row) return {id, title:row.title, channel:row.channelName, channelId:row.channelId, duration:row.durationSeconds ?? null};
    if (excluded.has(id) || stored.has(id)) return {id, title:id, channel:"",channelId:"",duration:null};
  }
  function match(videos: ImportVideo[]): ImportEntry[] {
    const seen = new Set<string>();
    return videos.map(video => {
      // Topic channels have separate IDs. A unique artist name can prefill
      // the editable talent field, but never verifies an alternate upload.
      const channelOwners = owners.get(video.channelId);
      const artist = normalize(video.channel.replace(/\s*(?:-\s*Topic|Ch\.?\s*hololive)$/iu,""));
      const talent = channelOwners ?? artistNames.get(artist);
      const entry: ImportEntry = {...video, candidates:[], status:"new", reason:"New",
        topic: /\bcover\b|歌ってみた|カバー/iu.test(video.title) ? "Music_Cover" : "Original_Song",
        owner: talent?.length === 1 ? talent[0] : "" };
      const skip = (reason:string): ImportEntry => ({...entry,status:"skipped",reason});
      if (seen.has(video.id) && video.id) return skip("Repeated");
      seen.add(video.id);
      if (excluded.has(video.id) || isExcludedHolodexChannelId(video.channelId)) return skip("Excluded");
      if (video.unavailable) return skip(video.unavailable);
      const direct = byId.get(video.id);
      const link = byId.get(links.get(video.id) ?? "");
      if (direct || link) {
        const chosen = candidate((direct ?? link)!);
        return {...entry, status:"matched", candidates:[chosen],
          reason: !direct ? "Verified" : chosen.custom ? "Custom" : "Matched"};
      }
      if (stored.has(video.id)) return skip("Unavailable");
      const report = reports.get(video.id);
      const target = report && byId.get(report.target);
      const keys = aliases(video.title, video.channel);
      const options = new Set<HololiveMusicRow>();
      if (target) options.add(target);
      for (const key of keys) for (const row of names.get(key) ?? []) options.add(row);
      const ranked = [...options].map(row => {
        const credit = (!!video.channelId && row.channelId === video.channelId) ||
          (channelOwners?.length === 1 && row.ownedIdolIds.includes(channelOwners[0]));
        const suggestedArtist = entry.owner && row.ownedIdolIds.includes(entry.owner);
        const delta = video.duration && row.durationSeconds ? Math.abs(video.duration - row.durationSeconds) : Infinity;
        const sameTitle = normalize(row.songName || row.title) === normalize(video.title);
        const score = (row === target ? 16 : 0) + (credit ? 8 : suggestedArtist ? 6 : 0) +
          (sameTitle ? 4 : 0) + (delta <= 6 ? 2 : 0);
        return {row, credit, delta, score};
      }).filter(item => item.score > 0).sort((a,b) => b.score - a.score || a.delta - b.delta);
      const best = ranked[0];
      if (target && report && best?.row === target && mirrorReasons.has(report.reason) && best.delta <= 6 &&
          !edition([video.title, report.title, target.title, target.songName].join(" ")) &&
          best.credit &&
          [...aliases(target.songName || target.title, target.channelName)].some(k => keys.has(k))) {
        return {...entry, status:"matched", reason:"Verified", candidates:[candidate(target)]};
      }
      if (best) return {...entry, status:"review", reason:"Review", candidates:ranked.slice(0,5).map(r => candidate(r.row))};
      return entry;
    });
  }
  return {local, match, byId, excluded, stored};
}
