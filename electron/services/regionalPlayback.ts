import fs from "node:fs";
import path from "node:path";
import { isCalendarDate } from "../../src/shared/musicReleaseDates";
import type { DatabaseService } from "./database";
import type { YouTubeVideoStatsService } from "./youtubeVideoStatsService";

const minute = 60_000;
const day = 1440 * minute;
type Hold = { id: string; checked: string; published: string; release: string | null; deferred: number; restricted: number };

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

const week = 7 * day;
const retryDelays = [15 * minute, 60 * minute, 4 * 60 * minute, 12 * 60 * minute, day];
type Retry = { attempts: number; at: number; release: string | null; restricted: number };

function releaseTime(row: Hold) {
  // YouTube release dates are calendar dates. Parsing just YYYY-MM-DD would
  // schedule a US listener's check on the preceding evening.
  return row.release && isCalendarDate(row.release) ? Date.parse(row.release + "T00:00:00") : 0;
}

function dueAt(row: Hold, retry: Retry | undefined, now: number) {
  const release = releaseTime(row);
  if (release > now) return release;
  const previous = retry && retry.release === row.release && retry.restricted === row.restricted && retry.at <= now + week
    ? retry.at : 0;
  const checked = Date.parse(row.checked);
  // Fresh catalogs already attest to long-standing restrictions. Revisit them
  // only if that evidence goes stale, or a local hold now looks playable.
  if (row.restricted && checked >= release && checked <= now &&
      Math.max(release, Date.parse(row.published) || 0) < now - 3 * day) return Math.max(previous, checked + week);
  return previous;
}

export class RegionalPlayback {
  private readonly retries = new Map<string, Retry>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private busy = false;
  private pending = false;
  private region = "";
  private apiRetryAt = 0;

  constructor(private readonly db: DatabaseService, private readonly youtube: Pick<YouTubeVideoStatsService, "checkAvailability">,
    private readonly systemRegion: () => string, private readonly notify: () => void, private readonly fetcher = fetch,
    private readonly cacheDirectory?: string) {}

  private get cacheFile() {
    return this.cacheDirectory && /^[A-Z]{2}$/.test(this.region)
      ? path.join(this.cacheDirectory, "regional-retries-" + this.region + ".json") : null;
  }

  private loadRetries() {
    this.retries.clear();
    const file = this.cacheFile;
    if (!file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Retry>;
      for (const [id, retry] of Object.entries(saved)) {
        if (/^[\w-]{11}$/.test(id) && Number.isSafeInteger(retry?.at) && Number.isInteger(retry.attempts) &&
            retry.attempts > 0 && retry.attempts <= retryDelays.length) this.retries.set(id, retry);
      }
    } catch { /* A missing or unreadable cache cannot suppress a check. */ }
  }

  private saveRetries() {
    const file = this.cacheFile;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(Object.fromEntries(this.retries)));
    } catch { /* Keep the in-memory schedule if the cache directory is read-only. */ }
  }

  wake() {
    if (this.stopped) return;
    const configured = this.db.getSettings()["sources.youtubeRegionCode"]?.trim().toUpperCase();
    const region = configured || this.systemRegion().toUpperCase();
    if (this.region !== region) {
      const changed = !!this.region;
      this.region = region;
      this.db.setPlaybackRegion(region);
      this.loadRetries();
      if (changed) this.notify();
    }
    if (this.busy) this.pending = true;
    else this.schedule(2500);
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (this.stopped || !Number.isFinite(delay)) return;
    // Long release windows exceed the maximum Node timer. A capped wake only
    // recalculates deadlines and never authorizes an early request.
    this.timer = setTimeout(() => {
      void this.check().catch(() => this.schedule(15 * minute));
    }, Math.min(2_147_483_647, Math.max(0, delay)));
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private holds(region: string) {
    const country = " " + region + " ";
    // Before regional filtering, a failed local check made the video inactive.
    // Only retry those holds for verified, still-listed official releases.
    return this.db.select<Hold>(`SELECT r.youtube_video_id AS id, r.checked_at AS checked, v.published_at AS published,
      v.official_catalog_active=0 AS deferred, instr(r.blocked,?)>0 AS restricted,
      (SELECT MIN(release_date) FROM hololive_music_release_dates d WHERE d.youtube_video_id=r.youtube_video_id
         AND d.basis != 'recording_upload') AS release
      FROM hololive_music_regions r JOIN hololive_music_videos v USING(youtube_video_id)
      WHERE v.status NOT IN ('upcoming','live') AND v.source_kind='official'
        AND ((v.official_catalog_active=1 AND instr(r.blocked,?)>0)
          OR (v.official_catalog_active=0
            AND EXISTS(SELECT 1 FROM settings WHERE key='internal.musicAvailabilityDeferred.' || r.youtube_video_id)
            AND EXISTS(SELECT 1 FROM hololive_music_duplicate_removals m WHERE m.removed_youtube_video_id=r.youtube_video_id AND m.reason='catalog_entry_verified')))
        AND NOT EXISTS (SELECT 1 FROM hololive_music_exclusions e WHERE e.youtube_video_id=r.youtube_video_id)
      ORDER BY v.published_at DESC, r.youtube_video_id`, [country, country]);
  }

  private plan(now: number) {
    return this.holds(this.region).filter(row => /^[\w-]{11}$/.test(row.id))
      .map(row => ({ row, at: dueAt(row, this.retries.get(row.id), now) }))
      .sort((a, b) => a.at - b.at);
  }

  async check(now = Date.now()) {
    const region = this.region;
    if (this.stopped || this.busy || !/^[A-Z]{2}$/.test(region)) return;
    clearTimeout(this.timer);
    this.busy = true;
    try {
      const plan = this.plan(now);
      const outstanding = new Set(plan.map(entry => entry.row.id));
      const previousSize = this.retries.size;
      for (const id of this.retries.keys()) if (!outstanding.has(id)) this.retries.delete(id);
      if (previousSize !== this.retries.size) this.saveRetries();
      if (!plan.length || plan[0].at > now) {
        if (plan.length) this.schedule(plan[0].at - now);
        return;
      }
      const keyed = now >= this.apiRetryAt && !!this.db.getSettings()["sources.youtubeApiKey"]?.trim();
      const due = plan.filter(entry => entry.at <= now).slice(0, keyed ? 50 : 2).map(entry => entry.row);
      const ready = new Set<string>();
      let usePublicCheck = !keyed;
      if (keyed) {
        try {
          const result = await this.youtube.checkAvailability({ youtubeVideoIds: due.map(row => row.id), regionCode: region });
          for (const id of result.availableVideoIds) ready.add(id);
        } catch {
          this.apiRetryAt = now + 60 * minute;
          usePublicCheck = true;
          due.splice(2);
        }
      }
      if (usePublicCheck) {
        for (const row of due) {
          if (this.stopped || region !== this.region) return;
          if (await publicCheck(row.id, region, this.fetcher).catch(() => false)) ready.add(row.id);
        }
      }
      if (this.stopped || region !== this.region) return;
      const current = new Map(this.holds(region).map(row => [row.id, row]));
      const verified = due.filter(row => {
        const fresh = current.get(row.id);
        return fresh && fresh.checked === row.checked && fresh.deferred === row.deferred &&
          fresh.release === row.release && fresh.restricted === row.restricted;
      });
      const playable = verified.filter(row => ready.has(row.id));
      const restored = new Set<string>();
      if (playable.length) this.db.transaction(() => {
        for (const {id, deferred} of playable) {
          if (deferred && !this.db.restoreHololiveMusicVideoAvailability(id)) continue;
          this.db.run("UPDATE hololive_music_regions SET blocked=replace(blocked,?,' ') WHERE youtube_video_id=?",
            [" " + region + " ", id]);
          this.db.run("DELETE FROM hololive_music_regions WHERE youtube_video_id=? AND trim(blocked)=''", [id]);
          restored.add(id);
        }
      });
      // Only attempted tracks get a deadline. Untried tracks keep their place
      // ahead of any retry, even when the configured API key fails.
      for (const row of verified) {
        if (restored.has(row.id)) { this.retries.delete(row.id); continue; }
        const prior = this.retries.get(row.id);
        const attempts = Math.min(retryDelays.length, 1 + (prior?.release === row.release && prior.restricted === row.restricted ? prior.attempts : 0));
        const recent = Math.max(releaseTime(row), Date.parse(row.published) || 0) >= now - 3 * day;
        const delay = recent || !row.restricted ? retryDelays[attempts - 1] : week;
        this.retries.set(row.id, { attempts, at: now + delay, release: row.release, restricted: row.restricted });
      }
      if (verified.length) this.saveRetries();
      if (restored.size) this.notify();
      const next = this.plan(now)[0];
      if (next) this.schedule(next.at <= now ? 30_000 : next.at - now);
    } finally {
      this.busy = false;
      if (this.pending) { this.pending = false; this.wake(); }
    }
  }
}
