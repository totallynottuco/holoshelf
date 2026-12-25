import type { DatabaseService } from "./database";
import type { YouTubeVideoStatsService } from "./youtubeVideoStatsService";

const minute = 60_000;
const day = 1440 * minute;
type Hold = { id: string; checked: string; published: string; release: string | null; deferred: number };

// Only read the public page's metadata. A challenge, a different video, or a
// generic error is inconclusive and must never lift a known restriction.
export function confirmsRegionalPlayback(html: string, id: string, region: string): boolean {
  const marker = "var ytInitialPlayerResponse = ";
  const start = html.indexOf(marker);
  const end = html.indexOf(";</script>", start);
  if (start < 0 || end < 0) return false;
  try {
    const player = JSON.parse(html.slice(start + marker.length, end));
    const status = player.playabilityStatus;
    const allowed = player.microformat?.playerMicroformatRenderer?.availableCountries;
    return player.videoDetails?.videoId === id && status?.status === "OK" && status.playableInEmbed === true &&
      Array.isArray(allowed) && allowed.includes(region);
  } catch { return false; }
}

async function publicCheck(id: string, region: string, fetcher: typeof fetch) {
  const response = await fetcher("https://www.youtube.com/watch?v=" + id + "&hl=en", {
    signal: AbortSignal.timeout(10_000), redirect: "error", headers: { Accept: "text/html" }
  });
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return false;
    const decoder = new TextDecoder();
    let html = "";
    while (html.length < 3_000_000) {
      const { value, done } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
      const start = html.indexOf("var ytInitialPlayerResponse = ");
      if (start >= 0 && html.includes(";</script>", start)) return confirmsRegionalPlayback(html, id, region);
    }
    return false;
  } finally { await reader.cancel(); }
}

export class RegionalPlayback {
  private readonly next = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private busy = false;
  private region = "";

  constructor(private readonly db: DatabaseService, private readonly youtube: Pick<YouTubeVideoStatsService, "checkAvailability">,
    private readonly systemRegion: () => string, private readonly notify: () => void, private readonly fetcher = fetch) {}

  wake() {
    if (this.stopped) return;
    const configured = this.db.getSettings()["sources.youtubeRegionCode"]?.trim().toUpperCase();
    const region = configured || this.systemRegion().toUpperCase();
    if (this.region !== region) {
      const changed = !!this.region;
      this.region = region;
      this.db.setPlaybackRegion(region);
      this.next.clear();
      if (changed) this.notify();
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = setTimeout(() => this.wake(), minute);
      this.timer.unref();
      void this.check().catch(() => undefined);
    }, 2500);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async check(now = Date.now()) {
    const region = this.region;
    if (this.stopped || this.busy || !/^[A-Z]{2}$/.test(region)) return;
    // Before regional filtering, a failed local check made the video inactive.
    // Only retry those holds for verified, still-listed official releases.
    const holds = this.db.select<Hold>(`SELECT r.youtube_video_id AS id, r.checked_at AS checked, v.published_at AS published,
      v.official_catalog_active=0 AS deferred,
      (SELECT MIN(release_date) FROM hololive_music_release_dates d WHERE d.youtube_video_id=r.youtube_video_id
         AND d.basis != 'recording_upload') AS release
      FROM hololive_music_regions r JOIN hololive_music_videos v USING(youtube_video_id)
      WHERE v.status NOT IN ('upcoming','live') AND v.source_kind='official'
        AND ((v.official_catalog_active=1 AND instr(r.blocked,?)>0)
          OR (v.official_catalog_active=0
            AND EXISTS(SELECT 1 FROM settings WHERE key='internal.musicAvailabilityDeferred.' || r.youtube_video_id)
            AND EXISTS(SELECT 1 FROM hololive_music_duplicate_removals m WHERE m.removed_youtube_video_id=r.youtube_video_id AND m.reason='catalog_entry_verified')))
        AND NOT EXISTS (SELECT 1 FROM hololive_music_exclusions e WHERE e.youtube_video_id=r.youtube_video_id)
      ORDER BY v.published_at DESC`, [" " + region + " "]);
    const keyed = !!this.db.getSettings()["sources.youtubeApiKey"]?.trim();
    const due = holds.filter(row => /^[\w-]{11}$/.test(row.id) && (this.next.get(row.id) ?? 0) <= now).slice(0, keyed ? 50 : 2);
    if (!due.length) return;
    this.busy = true;
    try {
      for (const row of due) {
        const recent = Math.max(Date.parse(row.published) || 0, Date.parse(row.release ?? "") || 0) >= now - 3 * day;
        this.next.set(row.id, now + (recent ? 5 * minute : day));
      }
      const ready = new Set<string>();
      let usePublicCheck = !keyed;
      if (keyed) {
        try {
          const result = await this.youtube.checkAvailability({ youtubeVideoIds: due.map(row => row.id), regionCode: region });
          for (const id of result.availableVideoIds) ready.add(id);
        } catch {
          usePublicCheck = true;
          for (const row of due.slice(2)) this.next.set(row.id, now + minute);
        }
      }
      if (usePublicCheck) {
        for (const row of due.slice(0, 2)) {
          if (this.stopped || region !== this.region) return;
          if (await publicCheck(row.id, region, this.fetcher).catch(() => false)) ready.add(row.id);
        }
      }
      if (!ready.size || this.stopped || region !== this.region) return;
      // A new catalog may have replaced the evidence while this request was in flight.
      let changed = false;
      this.db.transaction(() => {
        for (const { id, checked, deferred } of due) {
          if (!ready.has(id)) continue;
          if (deferred) {
            if (!this.db.select(`SELECT 1 FROM hololive_music_regions r JOIN hololive_music_duplicate_removals m
              ON m.removed_youtube_video_id=r.youtube_video_id
              WHERE r.youtube_video_id=? AND r.checked_at=? AND m.reason='catalog_entry_verified'`, [id, checked]).length ||
              !this.db.restoreHololiveMusicVideoAvailability(id)) continue;
            changed = true;
          }
          this.db.run(`UPDATE hololive_music_regions SET blocked=replace(blocked,?,' ')
            WHERE youtube_video_id=? AND checked_at=? AND instr(blocked,?)>0
              AND NOT EXISTS (SELECT 1 FROM hololive_music_exclusions e WHERE e.youtube_video_id=hololive_music_regions.youtube_video_id)`,
          [" " + region + " ", id, checked, " " + region + " "]);
          changed ||= this.db.select<{ n: number }>("SELECT changes() n")[0].n > 0;
        }
        this.db.run("DELETE FROM hololive_music_regions WHERE trim(blocked)=''");
      });
      if (changed) this.notify();
    } finally { this.busy = false; }
  }
}
