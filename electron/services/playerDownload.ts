import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import type { HololiveMusicRow } from "../../src/shared/contracts";

const run = promisify(execFile);

export function playerDownloadFileName(row: HololiveMusicRow | undefined, fallback: string, extension: "mp3" | "jpg"): string {
  const credits = row?.participants.filter(person => person.role !== "mentioned") ?? [];
  const artists = [...new Set(credits.map(person => person.idolName.trim()).filter(Boolean))];
  const channel = row?.channelName.replace(/\s*-\s*Topic$/i, "").trim();
  const artist = artists.join(" & ") || channel || "Unknown Artist";
  let song = row?.songName?.trim();
  if (!song || song === row?.title) {
    const upload = (row?.title || fallback).replace(/[【[(]\s*(?:official\s+)?(?:music\s+video|mv|official\s+audio)\s*[】\])]/gi, "").trim();
    const parts = upload.split(/\s*[／/｜|]\s*|\s+[-–—]\s+/u);
    const knownArtists = [artist, ...artists, channel].filter((name): name is string => Boolean(name));
    const isArtist = (part: string) => knownArtists.some(name =>
      name.localeCompare(part, undefined, {sensitivity: "base"}) === 0 ||
      (part.length >= 2 && name === channel && name.split(/\s+/u).includes(part)));
    if (parts.length > 1 && isArtist(parts[0])) parts.shift();
    else if (parts.length > 1 && isArtist(parts[parts.length - 1])) parts.pop();
    song = parts.join(" - ").trim() || "Untitled";
  }
  const safe = (value: string) => value.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return `${safe(artist).slice(0, 90)} - ${safe(song).slice(0, 135)}.${extension}`;
}

async function saveThumbnail(videoId: string, output: string) {
  for (const size of ["maxresdefault", "sddefault", "hqdefault", "mqdefault", "default"]) {
    const response = await fetch(`https://i.ytimg.com/vi/${videoId}/${size}.jpg`, {signal: AbortSignal.timeout(20000)});
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Thumbnail download failed (HTTP ${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const {format, width} = await sharp(bytes).metadata();
    if (format !== "jpeg" || !width || (size !== "default" && width <= 120)) continue;
    await fs.writeFile(output, bytes);
    return;
  }
  throw new Error("No thumbnail is available for this video.");
}

export async function downloadPlayerMedia(videoId: string, kind: "mp3" | "thumbnail", destination: string, tools: {downloader: string; encoder: string}) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error("Invalid YouTube video ID");
  const directory = await fs.mkdtemp(path.join(path.dirname(destination), ".holoshelf-"));
  const output = path.join(directory, kind === "mp3" ? "audio.mp3" : "thumbnail.jpg");
  try {
    if (kind === "thumbnail") await saveThumbnail(videoId, output);
    else {
      const options = {cwd: directory, windowsHide: true, timeout: 600000};
      try {
        await run(tools.downloader, ["--ignore-config", "--no-plugin-dirs", "--no-playlist", "--no-progress", "--no-cache-dir",
          "--no-js-runtimes", "--js-runtimes", `node:${process.execPath}`, "--fixup", "never",
          "-f", "bestaudio/best", "-o", "source", "--", `https://www.youtube.com/watch?v=${videoId}`],
          {...options, env: {...process.env, ELECTRON_RUN_AS_NODE: "1"}});
      } catch (error) {
        const detail = (error as {stderr?: string}).stderr?.split(/\r?\n/).find(line => line.startsWith("ERROR:"));
        throw new Error(detail?.replace(/^ERROR:\s*/, "") || "Could not download audio from YouTube.");
      }
      await run(tools.encoder, ["-nostdin", "-loglevel", "error", "-protocol_whitelist", "file", "-i", "source",
        "-map", "0:a:0", "-vn", "-codec:a", "libmp3lame", "-q:a", "0", "audio.mp3"], options);
    }
    await fs.rename(output, destination);
  } finally {
    await fs.rm(directory, {recursive:true, force:true});
  }
}
