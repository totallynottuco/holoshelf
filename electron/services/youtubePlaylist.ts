import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ImportVideo } from "../../src/shared/playlistImport";
import { parseYouTubeVideoId } from "./youtubeVideoStatsService";

export const videoIdPattern = /^[\w-]{11}$/;
export const importLimit = 5000;
export interface VideoDetails extends ImportVideo {
  published?: string;
  views?: number;
  verified?: boolean;
}

export function parseImportInput(input: string): { playlist?: string; ids: string[] } {
  const parts = input.trim().split(/[\s,]+/);
  if (parts.length > importLimit) throw new Error("Import up to 5,000 videos at a time.");
  const ids: string[] = [];
  for (const part of parts) {
    let url: URL;
    try { url = new URL(part); } catch { throw new Error("Paste a YouTube playlist or video links."); }
    if (!/^https?:$/.test(url.protocol) || !/^(?:(?:www|music|m)\.)?(?:youtube\.com|youtu\.be)$/i.test(url.hostname)) {
      throw new Error("Only YouTube links are supported.");
    }
    const list = url.searchParams.get("list");
    if (list && parts.length === 1) {
      if (!/^[\w-]{10,100}$/.test(list) || /^(RD|WL$|LL$)/.test(list)) {
        throw new Error("Use a saved public or unlisted playlist, or paste individual video links.");
      }
      return { playlist: list, ids };
    }
    const id = parseYouTubeVideoId(part);
    if (!id) throw new Error("Paste one playlist or a list of video links.");
    ids.push(id);
  }
  return { ids };
}

export function readVideo(item: Record<string, unknown>, full: boolean): VideoDetails {
  const text = (key: string) => typeof item[key] === "string" ? item[key].trim() : "";
  const id = text("id");
  const title = text("title");
  const date = text("upload_date").replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
  const duration = typeof item.duration === "number" && item.duration > 0 ? Math.round(item.duration) : null;
  const blocked = !videoIdPattern.test(id) || !title || /^\[?(?:private|deleted|unavailable) video\]?$/i.test(title)
    || (!!item.availability && !["public", "unlisted"].includes(text("availability")))
    || ["is_upcoming", "is_live", "post_live"].includes(text("live_status"))
    || Number(item.age_limit) >= 18 || item.playable_in_embed === false;
  const verified = full && !blocked && !!title && !!duration && !!text("channel_id") &&
    ["public","unlisted"].includes(text("availability")) && item.playable_in_embed === true &&
    /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date));
  return {
    id, title: title || "Unavailable video", channel: text("channel"), channelId: text("channel_id"),
    duration, published: date, views: typeof item.view_count === "number" ? item.view_count : undefined,
    verified, unavailable: blocked ? "Unavailable" : full && !verified ? "Unverified" : undefined
  };
}

export interface PlaylistReader {
  list(id: string, signal: AbortSignal, progress: (done: number, total: number) => void):
    Promise<{title: string; videos: VideoDetails[]}>;
  details(ids: string[], signal: AbortSignal, progress: (done: number) => void): Promise<Map<string, VideoDetails>>;
}

// Only canonical YouTube URLs constructed from validated IDs reach the bundled
// reader. Never load local configs, credentials, cookies or plugins.
export class YouTubePlaylistReader implements PlaylistReader {
  constructor(private readonly executable: string) {}

  async list(id: string, signal: AbortSignal, progress: (done: number, total: number) => void) {
    if (!/^[\w-]{10,100}$/.test(id)) throw new Error("Invalid playlist.");
    let title = "", total = 0;
    const videos: VideoDetails[] = [];
    await this.read(["--flat-playlist", "--yes-playlist", "--playlist-end", String(importLimit + 1),
      "--", "https://www.youtube.com/playlist?list=" + id], signal, item => {
      if (typeof item.playlist_title === "string") title = item.playlist_title;
      if (typeof item.playlist_count === "number") total = item.playlist_count;
      videos.push(readVideo(item, false));
      if (videos.length > importLimit || total > importLimit) throw new Error("Import up to 5,000 videos at a time.");
      progress(videos.length, total);
    });
    if (!videos.length) throw new Error("No videos found. Check that the playlist is public or unlisted.");
    if (total > videos.length) throw new Error("YouTube returned an incomplete playlist. Please retry.");
    return { title: title || "YouTube playlist", videos };
  }

  async details(ids: string[], signal: AbortSignal, progress: (done: number) => void) {
    const requested = new Set(ids);
    const result = new Map<string, VideoDetails>();
    if (!requested.size) return result;
    if (ids.some(id => !videoIdPattern.test(id))) throw new Error("Invalid video ID.");
    await this.read(["--no-playlist", "--ignore-errors", "--batch-file", "-"], signal, item => {
      const video = readVideo(item, true);
      if (requested.has(video.id)) result.set(video.id, video);
      progress(result.size);
    }, [...requested].map(id => "https://www.youtube.com/watch?v=" + id).join("\n") + "\n");
    return result;
  }

  private async read(args: string[], signal: AbortSignal, accept: (item: Record<string, unknown>) => void, stdin = "") {
    signal.throwIfAborted();
    const child = spawn(this.executable, [
      "--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--skip-download", "--simulate", "--no-progress",
      "--no-js-runtimes", "--js-runtimes", "node:" + process.execPath, "--socket-timeout", "15",
      "--retries", "1", "--extractor-retries", "1", "--encoding", "utf-8",
      "--print", "%(.{playlist_title,playlist_count,id,title,channel,channel_id,duration,availability,live_status,view_count,upload_date,playable_in_embed,age_limit})j",
      ...args
    ], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    let error = "", timedOut = false;
    const stop = () => { child.kill(); };
    const timeout = setTimeout(() => { timedOut = true; stop(); }, 90000);
    const completion = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(-1));
      child.once("close", code => resolve(code));
    });
    signal.addEventListener("abort", stop, {once: true});
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
    child.stderr.on("data", chunk => { error = (error + chunk).slice(-4096); });
    try {
      for await (const line of createInterface({input: child.stdout})) {
        if (!line.trim()) continue;
        timeout.refresh();
        accept(JSON.parse(line));
      }
      const code = await completion;
      signal.throwIfAborted();
      if (timedOut) throw new Error("YouTube stopped responding. Please retry.");
      if (code === -1) throw new Error("The bundled YouTube reader could not start.");
      if (code !== 0 && !stdin) throw new Error(/private|does not exist|unavailable/i.test(error)
        ? "Playlist unavailable. Use a public or unlisted link." : "Could not load the complete YouTube playlist. Please retry.");
      if (/429|too many requests|sign in to confirm/i.test(error)) throw new Error("YouTube limited this request. Try again later.");
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      if (child.exitCode === null && !child.killed) stop();
    }
  }
}
