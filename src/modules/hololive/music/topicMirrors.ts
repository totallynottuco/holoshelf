import { parseYoutubeReleaseDate } from "../../../shared/musicReleaseDates";
import { buildNormalizedHololiveMusicKey as key, hasHololiveLowPriorityVersionMarker } from "./classification";
import type { SongUpload } from "./presentations";

const separateRecording = /\b(?:live|concert|acoustic|piano|remix|mix|repaint|tour|solo|instrumental|karaoke|medley|mash[ -]?up|performance|dance|cover|ver|version|edit|take|rehearsal|remaster(?:ed)?|re[- ]?record(?:ed|ing)?)\b|(?:^|[\s_-])stem\b|ライブ|アコースティック|ピアノ|オフボーカル|歌い分け|メドレー|アレンジ|弾き語り|日本語版|英語版/iu;
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function splitCredit(title: string) {
  const feat = /^(.+?)\s*\(?\b(?:feat(?:uring)?|ft)(?:\.\s*|\s+)([^()]+?)\)?$/iu.exec(title.trim());
  return { name: key(feat?.[1] ?? title), guest: key(feat?.[2] ?? "") };
}

function distributorTrack(row: SongUpload) {
  const description = row.description?.normalize("NFKC") ?? "";
  const date = parseYoutubeReleaseDate(description);
  if (!date || !row.originalChannelId) return;
  const [provider, track, album, ...credits] = description.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const [name, ...artists] = (track ?? "").split(/\s+[·•]\s+/u);
  if (!/^Provided to YouTube by /iu.test(provider) || !artists.length || !key(name) || key(name) !== key(row.title)) return;
  const metadata = row.songName || row.songNames?.[0];
  if (metadata && !metadata.split(/\s+\/\s+/u).some(alias => key(alias) === key(name))) return;
  // Regional releases can translate both the song and album. Keep every other
  // distributor credit, including the guest, label, release date and writers.
  const signature = album && credits.some(line => /^Composer\b/iu.test(line)) && credits.some(line => /\bLyricist:/iu.test(line))
    ? JSON.stringify([row.originalChannelId, provider, artists, credits]) : null;
  return { row, ...splitCredit(name), date, artists, album, signature };
}

type Track = NonNullable<ReturnType<typeof distributorTrack>>;

function matchesVideo(track: Track, video: SongUpload) {
  const published = Date.parse(video.publishedAt ?? "");
  if (!Number.isFinite(published) || Math.abs(published - Date.parse(track.date)) > 7 * 86400000) return false;

  const title = video.title.normalize("NFKC");
  const quoted = /^[^「『」』]*[「『]([^「『」』]+)[」』]\s*(?:【|\[)?(?:official\s+)?(?:mv|music video)\b/iu.exec(title);
  const headline = quoted?.[1] ?? title.replace(/^(?:【|\[)(?:original|mv)(?:】|\])\s*/iu, "").split(/\/|【|\[/u)[0];
  const { name, guest } = splitCredit(headline);
  const external = video.originalChannelId && video.originalChannelId !== video.channelId;
  // External collaborations need the full featured credit on both uploads.
  if (external && (!guest || !video.participantIds?.length)) return false;
  if (track.guest !== guest) {
    if (track.guest || external || track.artists.length < 2) return false;
    const creditedGuest = key(track.artists[1].split("(")[0]);
    if (guest !== creditedGuest && (japanese.test(guest) === japanese.test(creditedGuest) ||
        !key(video.description ?? "").includes(key(headline)))) return false;
  }
  const metadata = video.songName || video.songNames?.[0];
  if (!metadata) return name === track.name;
  const titles = metadata.normalize("NFKC").split(/\s+\/\s+/u).map(splitCredit);
  if (titles.some(alias => alias.guest && alias.guest !== guest)) return false;
  const aliases = titles.map(alias => alias.name).filter(Boolean);
  if (!aliases.includes(name)) return false;
  // A distributor can print both aliases in the opposite order, e.g. "Title 〜曲名〜".
  return name === track.name || (aliases.length === 2 &&
    (aliases.includes(track.name) || aliases.join(" ") === track.name || aliases.reverse().join(" ") === track.name));
}

/** Only retire Topic tracks in favor of one matching direct upload. Regional
 * audio-only pairs may have disjoint playback territories, so keep both. */
export function planTopicMirrors(rows: readonly SongUpload[]) {
  const groups = new Map<string, SongUpload[]>();
  for (const row of rows) {
    if (row.excluded || row.topicId !== "Original_Song" || !row.channelId || !Number.isInteger(row.durationSeconds) ||
        (row.durationSeconds ?? 0) <= 0 || (row.songNames?.length ?? 0) > 1) continue;
    if (row.songName && row.songNames?.length && key(row.songName) !== key(row.songNames[0])) continue;
    const group = JSON.stringify([row.channelId, row.durationSeconds, [...new Set(row.participantIds)].sort()]);
    const entries = groups.get(group);
    if (entries) entries.push(row);
    else groups.set(group, [row]);
  }
  const matches: Array<{ removed: SongUpload; kept: SongUpload; reason: string }> = [];
  for (const group of groups.values()) {
    if (!group.some(row => row.providedToYoutube) || !group.some(row => !row.providedToYoutube)) continue;
    const videos: SongUpload[] = [], tracks: Track[] = [];
    for (const row of group) {
      const label = [row.title, row.songName, row.songNames?.[0]].join(" ").normalize("NFKC");
      if (separateRecording.test(label) || hasHololiveLowPriorityVersionMarker(label)) continue;
      if (!row.providedToYoutube) videos.push(row);
      else {
        const track = distributorTrack(row);
        if (track) tracks.push(track);
      }
    }
    for (const track of tracks) {
      const siblings = track.signature ? tracks.filter(other => other !== track && other.signature === track.signature) : [];
      const other = siblings.length === 1 && siblings[0].album !== track.album && siblings[0].guest === track.guest &&
        japanese.test(siblings[0].name) !== japanese.test(track.name) ? siblings[0] : undefined;
      const candidates = videos.filter(video => matchesVideo(track, video) || (other && matchesVideo(other, video)));
      if (candidates.length === 1) matches.push({ removed: track.row, kept: candidates[0], reason: "official_audio_duplicate_of_mv" });
    }
  }
  return matches;
}
