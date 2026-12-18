import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { YouTubeVideoStatsService, type YouTubeVideoAvailabilityCheckResult } from "./youtubeVideoStatsService";
import type {
  HololiveCustomTalentInput,
  HololiveCustomTalentPreview,
  HololiveCustomTalentRecord,
  HololiveMusicImportResult,
  HololiveMusicTopic
} from "../../src/shared/contracts";
import {
  HolodexApiClient,
  HolodexCatalogCoverageError,
  HOLODEX_CHANNEL_PAGE_SIZE,
  HOLODEX_DEFAULT_PAGE_SIZE,
  HOLODEX_DEFAULT_SEARCH_URL,
  HOLODEX_RELEASE_PAGE_SIZE,
  HOLODEX_RELEASE_CHANNEL_PAGE_SIZE,
  buildHolodexPageUrl,
  cleanupCatalogRows,
  makeCatalogRowsFromRecords,
  normalizeVideoDetail,
  normalizeHolodexSearchItem,
  normalizeHolodexVideoItemDetail,
  parseHolodexArtifactBundle,
  parseHolodexSearchUrl,
  type HolodexArtifactBundle,
  type HolodexCatalogRow,
  type HolodexChannelRecord,
  type HolodexVideoDetail,
  type HolodexVideoRecord
} from "../../src/modules/hololive/music";
import { planSongPresentations } from "../../src/modules/hololive/music/presentations";
import type { DatabaseService } from "./database";
import { mapConcurrent, requestConcurrency } from "../../src/shared/asyncPool";
import type { HolodexResponseCache } from "../../src/modules/hololive/music/holodexClient";

const HOLODEX_API_KEY_SETTING = "sources.holodexApiKey";
const HOLODEX_VIDEOS_FILE = "holodex_videos.csv";
const HOLODEX_DETAIL_CACHE_FILE = "holodex_video_details_cache.json";
const HOLODEX_DUPLICATES_FILE = "holodex_topic_duplicates.csv";
const HOLODEX_FULL_REFRESH_RATE_LIMIT = { maxRequests: 76, windowMs: 120_000, maxRetries: 8, requestTimeoutMs: 45_000 };
const HOLODEX_MUSIC_TOPICS = ["Music_Cover", "Original_Song"] as const;
// Holodex calls normal YouTube video uploads "stream"; this is not a request for clip videos.
const HOLODEX_VIDEO_TYPES = ["stream"] as const;
const CUSTOM_CHANNEL_RECENT_MUSIC_PAGE_LIMIT = 1;
const CUSTOM_CHANNEL_RECENT_MUSIC_PAGE_SIZE = 25;
const CUSTOM_CHANNEL_RECENT_MUSIC_TIMEOUT_MS = 10_000;

interface HolodexMusicServiceOptions {
  apiKey?: string | null;
  youtubeApiKey?: string | null;
  availabilityVerifier?: (youtubeVideoIds: string[]) => Promise<YouTubeVideoAvailabilityCheckResult>;
  requestConcurrency?: number;
  responseCache?: HolodexResponseCache;
}

export class HolodexMusicService {
  private readonly apiKeyOverride: string | null;
  private readonly concurrency: number;
  private readonly responseCache: HolodexResponseCache | null;
  private readonly youtubeApiKey: string | null;
  private readonly availabilityVerifier: (youtubeVideoIds: string[]) => Promise<YouTubeVideoAvailabilityCheckResult>;
  private readonly customAvailabilityVerifier: boolean;
  private verifiedAvailability: YouTubeVideoAvailabilityCheckResult | null = null;
  private refreshCoverage: Record<string, { total: number; fetched: number; pages: number; pageSize: number; complete: boolean }> = {};
  private refreshClient: {
    apiKey: string | null;
    maxRequests: number;
    windowMs: number;
    client: HolodexApiClient;
  } | null = null;

  constructor(
    private readonly database: DatabaseService,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly onProgress: ((message: string) => void) | null = null,
    options: HolodexMusicServiceOptions = {}
  ) {
    this.apiKeyOverride = options.apiKey?.trim() || null;
    this.concurrency = requestConcurrency(options.requestConcurrency);
    this.responseCache = options.responseCache ?? null;
    this.youtubeApiKey = options.youtubeApiKey?.trim() || null;
    this.customAvailabilityVerifier = Boolean(options.availabilityVerifier);
    this.availabilityVerifier = options.availabilityVerifier ?? ((youtubeVideoIds) => new YouTubeVideoStatsService(database, {
      apiKey: this.youtubeApiKey, fetcher: this.fetcher, requestConcurrency: this.concurrency,
      log: (message) => this.reportProgress(message)
    }).checkAvailability({ youtubeVideoIds }));
  }

  getRefreshCoverage() {
    const topics = Object.fromEntries(Object.entries(this.refreshCoverage).map(([topic, coverage]) => [topic, { ...coverage }]));
    return { topics, complete: Object.keys(topics).length === HOLODEX_MUSIC_TOPICS.length && Object.values(topics).every((topic) => topic.complete) };
  }

  getRefreshRequestMetrics() {
    const client = this.refreshClient?.client;
    return { ...(client?.getRequestMetrics() ?? { requests: 0, retries: 0 }), quotaWaitMs: client?.getQuotaWaitMs() ?? 0 };
  }

  getVerifiedAvailability(): YouTubeVideoAvailabilityCheckResult | null {
    return this.verifiedAvailability;
  }

  private assertAvailabilityConfigured(): void {
    if (!this.customAvailabilityVerifier && !this.youtubeApiKey && !this.database.getSettings()["sources.youtubeApiKey"]?.trim()) {
      throw new Error("A YouTube Data API key is required to verify song availability before importing. Configure it in Settings or the release secrets folder.");
    }
  }

  private async importVerifiedCatalog(
    rows: HolodexCatalogRow[],
    recordsById: Record<string, HolodexVideoRecord>,
    details: Record<string, HolodexVideoDetail>,
    source: "live" | "artifact",
    options: { replaceExisting?: boolean } = {},
    previousRemovals: HolodexArtifactBundle["duplicateRemovals"] = []
  ): Promise<HololiveMusicImportResult> {
    // Stored representatives participate in repair too, including ones absent from this Holodex page.
    const existing = rows.length ? this.database.select<{ youtube_video_id: string }>(
      `SELECT v.youtube_video_id FROM hololive_music_videos v
       WHERE COALESCE(v.source_kind, 'official') != 'user'
         AND NOT EXISTS (SELECT 1 FROM hololive_music_exclusions e WHERE e.youtube_video_id = v.youtube_video_id)
         AND (COALESCE(v.official_catalog_active, 1) = 1 OR EXISTS (
           SELECT 1 FROM settings s WHERE s.key = 'internal.musicAvailabilityDeferred.' || v.youtube_video_id
         ))`
    ) : [];
    const ids = [...new Set([...rows.map((row) => row.youtubeVideoId), ...existing.map((row) => row.youtube_video_id)])];
    if (ids.length > 0) this.assertAvailabilityConfigured();
    this.reportProgress(`Verifying ${ids.length} YouTube video(s) before choosing song representatives`);
    const verification = ids.length ? await this.availabilityVerifier(ids) : {
      checkedAt: new Date().toISOString(), requestedVideos: 0, availableVideoIds: [], deferredVideos: [], unavailableVideos: [], stats: []
    };
    const availableIds = new Set(verification.availableVideoIds);
    const statsById = new Map(verification.stats.map((stat) => [stat.youtubeVideoId, stat]));
    const deferred = [...verification.deferredVideos, ...verification.unavailableVideos];
    for (const stat of verification.stats) {
      const reason = this.database.getHololiveMusicSourceChannelMismatchReason(stat);
      if (reason && availableIds.has(stat.youtubeVideoId)) {
        availableIds.delete(stat.youtubeVideoId);
        deferred.push({ youtubeVideoId: stat.youtubeVideoId, reason });
      }
    }
    // Holodex can associate a Topic upload with an artist channel. Check its actual uploader too.
    for (const row of rows) {
      const detail = details[row.youtubeVideoId];
      const actual = statsById.get(row.youtubeVideoId);
      if (availableIds.has(row.youtubeVideoId) && detail?.providedToYoutube && detail.originalChannelId &&
        actual?.youtubeChannelId && detail.originalChannelId !== actual.youtubeChannelId) {
        availableIds.delete(row.youtubeVideoId);
        deferred.push({ youtubeVideoId: row.youtubeVideoId, reason: "YouTube's actual uploader does not match the imported Topic source." });
      }
    }
    const verifiedDetails = { ...details };
    const localOnlyIds = new Set(this.database.select<{ youtube_video_id: string }>(
      `SELECT youtube_video_id FROM hololive_music_exclusions UNION
       SELECT youtube_video_id FROM hololive_music_videos WHERE source_kind='user'`
    ).map(row => row.youtube_video_id));
    const verifiedRows = rows.filter((row) => availableIds.has(row.youtubeVideoId) && !localOnlyIds.has(row.youtubeVideoId)).map((row) => {
      const actual = statsById.get(row.youtubeVideoId);
      if (verifiedDetails[row.youtubeVideoId] && actual) {
        verifiedDetails[row.youtubeVideoId] = {
          ...verifiedDetails[row.youtubeVideoId], duration: actual.durationSeconds ?? verifiedDetails[row.youtubeVideoId].duration
        };
      }
      return { ...row, status: actual?.status ?? row.status, title: actual?.title || row.title };
    });
    // Complete replacement still keeps a freshly verified existing mirror candidate,
    // so a temporarily incomplete Holodex result cannot downgrade a good MV to audio.
    if (options.replaceExisting && verifiedRows.length) {
      const incoming = new Set(verifiedRows.map((row) => row.youtubeVideoId));
      const stored = this.database.select<{
        youtube_video_id: string; title: string; song_name: string | null; topic_id: HololiveMusicTopic;
        channel_id: string; channel_name: string; published_at: string; provided_to_youtube: number; duration_seconds: number | null;
      }>(`SELECT youtube_video_id, title, song_name, topic_id, channel_id, channel_name, published_at, provided_to_youtube, duration_seconds
          FROM hololive_music_videos WHERE COALESCE(source_kind, 'official') != 'user' AND COALESCE(official_catalog_active, 1) = 1`);
      const missing = stored.filter(row => typeof row.title === "string" && !incoming.has(row.youtube_video_id) &&
        !localOnlyIds.has(row.youtube_video_id) && availableIds.has(row.youtube_video_id));
      if (missing.length) {
        const cached = this.database.listHolodexDetailCache(missing.map(row => row.youtube_video_id));
        const missingRows: HolodexCatalogRow[] = missing.map(row => {
          const actual = statsById.get(row.youtube_video_id);
          const detail = cached[row.youtube_video_id];
          verifiedDetails[row.youtube_video_id] = normalizeVideoDetail(row.youtube_video_id, {
            ...detail, channelId: row.channel_id, duration: actual?.durationSeconds ?? row.duration_seconds,
            songNames: detail?.songNames.length ? detail.songNames : row.song_name ? [row.song_name] : [],
            providedToYoutube: Boolean(row.provided_to_youtube)
          });
          return { youtubeVideoId: row.youtube_video_id, youtubeUrl: `https://www.youtube.com/watch?v=${row.youtube_video_id}`,
            title: actual?.title || row.title, status: actual?.status ?? "past", topicId: row.topic_id,
            channelId: row.channel_id, channelName: row.channel_name, publishedAt: row.published_at };
        });
        const candidates = [...verifiedRows, ...missingRows].map(row => {
          const detail = verifiedDetails[row.youtubeVideoId];
          return { ...row, channelId: detail?.channelId || row.channelId, songName: detail?.songNames[0], songNames: detail?.songNames,
            originalChannelId: detail?.originalChannelId, providedToYoutube: detail?.providedToYoutube,
            durationSeconds: detail?.duration, description: detail?.description, participantIds: [...(detail?.mentions ?? []).map(m => m.channelId), ...(detail?.collabChannelIds ?? [])] };
        });
        const related = new Set<string>();
        for (const { removed, kept } of planSongPresentations(candidates)) {
          if (incoming.has(removed.youtubeVideoId)) related.add(kept.youtubeVideoId);
          if (incoming.has(kept.youtubeVideoId)) related.add(removed.youtubeVideoId);
        }
        verifiedRows.push(...missingRows.filter(row => related.has(row.youtubeVideoId)));
      }
    }
    // Validate every candidate first: an embargoed MV must never displace its playable audio.
    const verifiedRecords = Object.fromEntries(Object.entries(recordsById).map(([id, record]) => {
      const actual = statsById.get(id);
      return [id, actual ? { ...record, duration: actual.durationSeconds ?? record.duration, status: actual.status } : record];
    }));
    const cleanup = cleanupCatalogRows(verifiedRows, verifiedRecords, verifiedDetails);
    const result = this.database.importHolodexMusicArtifacts({
      rows: cleanup.rows, detailCache: verifiedDetails,
      duplicateRemovals: [
        ...previousRemovals.filter((removal) => removal.keptYoutubeVideoId && availableIds.has(removal.keptYoutubeVideoId)),
        ...cleanup.duplicateRemovals
      ]
    }, source, { ...options, deferredVideos: deferred, verifiedVideoIds: [...availableIds] });
    const storedIds = new Set(this.database.select<{ youtube_video_id: string }>(
      "SELECT youtube_video_id FROM hololive_music_videos"
    ).map((row) => row.youtube_video_id));
    const stats = verification.stats.filter((stat) => availableIds.has(stat.youtubeVideoId) && storedIds.has(stat.youtubeVideoId));
    this.database.upsertHololiveMusicVideoStats(stats);
    for (const stat of stats) this.database.restoreHololiveMusicVideoAvailability(stat.youtubeVideoId);
    this.verifiedAvailability = { ...verification, availableVideoIds: [...availableIds], stats, deferredVideos: deferred, unavailableVideos: [] };
    this.reportProgress(`Availability verified: ${stats.length} retained song(s); ${deferred.length} unavailable or not ready video(s) deferred`);
    return result;
  }

  async importArtifacts(directoryPath: string): Promise<HololiveMusicImportResult> {
    const artifactDirectory = path.resolve(directoryPath);
    const [videosCsvText, detailCacheJsonText, duplicateReportCsvText] = await Promise.all([
      fs.readFile(path.join(artifactDirectory, HOLODEX_VIDEOS_FILE), "utf8"),
      fs.readFile(path.join(artifactDirectory, HOLODEX_DETAIL_CACHE_FILE), "utf8"),
      fs
        .readFile(path.join(artifactDirectory, HOLODEX_DUPLICATES_FILE), "utf8")
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") {
            return "";
          }
          throw error;
        })
    ]);
    const bundle = parseHolodexArtifactBundle({
      videosCsvText,
      detailCacheJsonText,
      duplicateReportCsvText
    });

    return this.importVerifiedCatalog(bundle.rows, {}, bundle.detailCache, "artifact", {}, bundle.duplicateRemovals);
  }

  async refreshChannels(input: {
    maxRequestsPerWindow?: number | null;
    requestWindowMs?: number | null;
  } = {}): Promise<{ refreshedChannels: number; classifiedChannels: number; updatedAt: string }> {
    const client = this.createHolodexClient(input);
    return this.refreshChannelsWithClient(client);
  }

  async resolveCustomTalent(input: HololiveCustomTalentInput): Promise<HololiveCustomTalentPreview> {
    const client = this.createHolodexClient();
    const channelId = await this.resolveCustomTalentChannelId(input);
    const channel = await client.fetchChannel(channelId);
    if (!channel) {
      throw new Error(`Holodex does not know channel ${channelId}`);
    }

    const displayName = input.displayName?.trim() || channel.englishName || channel.name || channel.id;
    const twitter = channel.twitter?.trim() ?? "";
    const youtubeChannelUrl = `https://www.youtube.com/channel/${channel.id}`;
    return {
      channelId: channel.id,
      displayName,
      nativeName: channel.name || null,
      slug: this.slugifyTalent(displayName || channel.id),
      branch: channel.org || "Custom",
      generation: channel.group || "",
      officialUrl: youtubeChannelUrl,
      iconUrl: channel.photoUrl || "",
      profileImageUrl: channel.photoUrl || "",
      cardImageUrl: input.cardImageUrl?.trim() || null,
      youtubeChannelUrl,
      xHandle: twitter ? `@${twitter.replace(/^@/, "")}` : null,
      xUrl: twitter ? `https://x.com/${twitter.replace(/^@/, "")}` : null,
      subscriberCount: channel.subscriberCount,
      videoCount: channel.videoCount,
      clipCount: channel.clipCount,
      originalSongsUrl: input.originalSongsUrl?.trim() || null,
      coversUrl: input.coversUrl?.trim() || null
    };
  }

  async upsertCustomTalent(input: HololiveCustomTalentInput): Promise<HololiveCustomTalentRecord> {
    const preview = await this.resolveCustomTalent(input);
    return this.database.upsertHololiveCustomTalent(preview);
  }

  deleteCustomTalent(idolId: string): void {
    this.database.deleteHololiveCustomTalent(idolId);
  }

  async refreshCustomTalent(input: {
    idolId: string;
    pageLimit?: number | null;
    includeRelationships?: boolean | null;
    includeCollabs?: boolean | null;
    collabPageLimit?: number | null;
  }): Promise<HololiveMusicImportResult> {
    this.assertAvailabilityConfigured();
    const idol = this.database.listHololiveIdols().find((candidate) => candidate.id === input.idolId);
    const channelId = idol?.youtubeChannelId?.trim() ?? "";
    if (!idol || idol.source !== "custom" || !channelId) {
      throw new Error(`Unknown custom talent: ${input.idolId}`);
    }

    const client = this.createHolodexClient();
    const channel = await client.fetchChannel(channelId);
    if (channel) {
      this.database.refreshHolodexChannels([channel]);
    }

    const direct = await this.fetchCustomChannelMusicRecords(client, channelId, {
      includeRelationships: input.includeRelationships !== false,
      pageLimit: input.pageLimit ?? null,
      pageSize: 50
    });
    const collabChannelIdsByVideoId = new Map<string, Set<string>>();
    const collabDetails: Record<string, HolodexVideoDetail> = {};
    const collabs =
      input.includeCollabs === false
        ? []
        : await this.fetchCollabMusicRecords(client, {
            includeRelationships: input.includeRelationships !== false,
            pageLimit: input.collabPageLimit ?? 1,
            collabChannelIdsByVideoId,
            detailCache: collabDetails,
            channelLinks: [{ idolId: idol.id, youtubeChannelId: channelId }]
          });
    const records = [...direct.records, ...collabs];
    const rows = this.filterRowsToKnownHolodexChannels(makeCatalogRowsFromRecords(records), collabChannelIdsByVideoId);
    const directDetailIds = new Set([...Object.keys(direct.detailCache), ...Object.keys(collabDetails)]);
    const detailCache = {
      ...collabDetails,
      ...direct.detailCache,
      ...(await this.fetchDetailsForRows(
        client,
        rows.map((row) => row.youtubeVideoId).filter((videoId) => !directDetailIds.has(videoId)),
        {
          includeRelationships: input.includeRelationships !== false
        }
      ))
    };
    for (const [videoId, channelIds] of collabChannelIdsByVideoId) {
      if (detailCache[videoId]) {
        detailCache[videoId].collabChannelIds = [...new Set([...detailCache[videoId].collabChannelIds, ...channelIds])];
      }
    }
    return this.importVerifiedCatalog(rows, Object.fromEntries(records.map((record) => [record.youtubeVideoId, record])), detailCache, "live");
  }

  async refreshLive(input: {
    searchUrl?: string | null;
    pageLimit?: number | null;
    pageSize?: number | null;
    includeChannels?: boolean | null;
    includeCustomTalents?: boolean | null;
    includeRelationships?: boolean | null;
    includeCollabs?: boolean | null;
    collabPageLimit?: number | null;
    replaceExisting?: boolean | null;
    maxRequestsPerWindow?: number | null;
    requestWindowMs?: number | null;
  } = {}): Promise<HololiveMusicImportResult> {
    const startedAt = performance.now();
    this.refreshCoverage = {};
    this.verifiedAvailability = null;
    try {
      this.assertAvailabilityConfigured();
      const client = this.createHolodexClient(input);
      if (input.includeChannels !== false) {
        this.reportProgress("Refreshing Holodex channel metadata");
        await this.refreshChannelsWithClient(client);
      }

      const searchUrl = input.searchUrl ?? undefined;
      const records: HolodexVideoRecord[] = [];
      let rowsForCleanup: HolodexCatalogRow[] = [];
      let detailCache: Record<string, HolodexVideoDetail> = {};
      const collabChannelIdsByVideoId = new Map<string, Set<string>>();

      if (searchUrl) {
        const parsed = parseHolodexSearchUrl(searchUrl);
        const firstPage = await client.fetchSearchPage({
          searchUrl,
          rows: parsed.rows,
          pageNumber: parsed.page,
          pageSize: input.pageSize ?? undefined
        });
        const pageSize = Math.max(1, Math.round(input.pageSize ?? HOLODEX_DEFAULT_PAGE_SIZE));
        const pageCount = Math.max(1, Math.ceil(firstPage.total / pageSize));
        const requestedLimit = input.pageLimit ? Math.max(1, Math.round(input.pageLimit)) : pageCount;
        const lastPage = Math.min(pageCount, parsed.page + requestedLimit - 1);

        records.push(...this.normalizePageItems(firstPage.items, searchUrl, parsed.page, parsed.rows));
        this.reportProgress(`Fetched custom search page ${parsed.page}/${lastPage}`);

        for (let pageNumber = parsed.page + 1; pageNumber <= lastPage; pageNumber += 1) {
          const page = await client.fetchSearchPage({
            searchUrl,
            rows: parsed.rows,
            pageNumber,
            pageSize
          });
          records.push(...this.normalizePageItems(page.items, searchUrl, pageNumber, parsed.rows));
          if (pageNumber === lastPage || pageNumber % 10 === 0) {
            this.reportProgress(`Fetched custom search page ${pageNumber}/${lastPage}`);
          }
        }

        if (input.includeCollabs !== false) {
          records.push(
            ...(await this.fetchCollabMusicRecords(client, {
              includeRelationships: input.includeRelationships !== false,
              pageLimit: input.collabPageLimit ?? 1,
              collabChannelIdsByVideoId
            }))
          );
        }

        const rows = makeCatalogRowsFromRecords(records);
        const candidateRows = this.filterRowsToKnownHolodexChannels(rows, collabChannelIdsByVideoId);
        rowsForCleanup = candidateRows;
        detailCache = await this.fetchDetailsForRows(client, candidateRows.map((row) => row.youtubeVideoId), {
          includeRelationships: input.includeRelationships !== false
        });
      } else {
        const officialResult = await this.fetchOfficialMusicVideoRecords(client, {
          includeRelationships: input.includeRelationships !== false,
          pageLimit: input.pageLimit ?? null,
          pageSize: input.pageSize ?? HOLODEX_RELEASE_PAGE_SIZE
        });
        records.push(...officialResult.records);
        detailCache = officialResult.detailCache;
        rowsForCleanup = makeCatalogRowsFromRecords(records);

        if (input.includeCustomTalents !== false) {
          const customResult = await this.fetchCustomTalentMusicRecords(client, {
            includeRelationships: input.includeRelationships !== false,
            pageLimit: input.pageLimit ?? null,
            pageSize: input.pageSize ?? 50
          });
          records.push(...customResult.records);
          detailCache = { ...detailCache, ...customResult.detailCache };
        }

        if (input.includeCollabs !== false) {
          const officialIdolIds =
            input.includeCustomTalents === false
              ? new Set(this.database.listHololiveIdols().filter((idol) => idol.source !== "custom").map((idol) => idol.id))
              : null;
          const officialOnlyChannelLinks = officialIdolIds
            ? this.database.listHololiveIdolMainChannels().filter((link) => officialIdolIds.has(link.idolId))
            : undefined;
          records.push(
            ...(await this.fetchCollabMusicRecords(client, {
              includeRelationships: input.includeRelationships !== false,
              pageLimit: input.collabPageLimit ?? 1,
              collabChannelIdsByVideoId,
              detailCache,
              channelLinks: officialOnlyChannelLinks
            }))
          );
        }

        const candidateRows = this.filterRowsToKnownHolodexChannels(makeCatalogRowsFromRecords(records), collabChannelIdsByVideoId);
        const missingDetailIds = candidateRows
          .map((row) => row.youtubeVideoId)
          .filter((videoId) => !detailCache[videoId] || (input.includeRelationships !== false && !detailCache[videoId].relationshipsLoaded));
        if (missingDetailIds.length) {
          detailCache = {
            ...detailCache,
            ...(await this.fetchDetailsForRows(client, missingDetailIds, {
              includeRelationships: input.includeRelationships !== false
            }))
          };
        }
        rowsForCleanup = candidateRows;
      }

      for (const [videoId, collabChannelIds] of collabChannelIdsByVideoId) {
        if (detailCache[videoId]) {
          detailCache[videoId].collabChannelIds = [...new Set([...detailCache[videoId].collabChannelIds, ...collabChannelIds])];
          detailCache[videoId].relationshipsLoaded = input.includeRelationships !== false;
        }
      }
      const fetchedAt = performance.now();
      const metrics = client.getRequestMetrics();
      this.reportProgress(`Holodex requests: ${metrics.requests}, retries: ${metrics.retries}, concurrency: ${this.concurrency}`);
      this.reportProgress(`Holodex quota wait time: ${(client.getQuotaWaitMs() / 1000).toFixed(1)}s`);
      const importingAt = performance.now();
      this.reportProgress(`Holodex fetching: ${((fetchedAt - startedAt) / 1000).toFixed(1)}s; cleanup: ${((importingAt - fetchedAt) / 1000).toFixed(1)}s`);
      const result = await this.importVerifiedCatalog(
        rowsForCleanup, Object.fromEntries(records.map((record) => [record.youtubeVideoId, record])), detailCache,
        "live", { replaceExisting: Boolean(input.replaceExisting) }
      );
      this.reportProgress(`YouTube verification and Holodex database import: ${((performance.now() - importingAt) / 1000).toFixed(1)}s`);
      return result;
    } catch (error) {
      if (error instanceof HolodexCatalogCoverageError) {
        await this.responseCache?.discard?.();
        this.reportProgress("Discarded the inconsistent Holodex page cache; the next refresh will fetch fresh pages");
      }
      return this.database.recordFailedHolodexRefresh({
        source: "live",
        error: error instanceof Error ? error.message : "Holodex live refresh failed"
      });
    }
  }

  private reportProgress(message: string): void {
    this.onProgress?.(message);
  }

  private async resolveCustomTalentChannelId(input: HololiveCustomTalentInput): Promise<string> {
    const candidates = [
      input.channelInput,
      input.originalSongsUrl ?? "",
      input.coversUrl ?? ""
    ].flatMap((value) => this.extractChannelIdsFromInput(value));
    const uniqueCandidates = [...new Set(candidates)];
    if (uniqueCandidates.length > 1) {
      throw new Error(`Custom talent inputs point at multiple channels: ${uniqueCandidates.join(", ")}`);
    }
    if (uniqueCandidates.length === 1) {
      return uniqueCandidates[0];
    }

    const handle = this.extractYouTubeHandle(input.channelInput);
    if (handle) {
      return this.resolveYouTubeHandleToChannelId(handle);
    }

    throw new Error("Could not resolve a YouTube channel id. Use a UC... channel ID, YouTube channel URL, @handle, or Holodex search URL.");
  }

  private extractChannelIdsFromInput(value: string): string[] {
    const text = value.trim();
    if (!text) {
      return [];
    }

    const directMatches = [...text.matchAll(/\b(UC[\w-]{20,})\b/g)].map((match) => match[1]);
    try {
      const parsed = new URL(text);
      if (parsed.hostname.includes("holodex.net") && parsed.searchParams.has("q")) {
        directMatches.push(
          ...parseHolodexSearchUrl(text)
            .rows.filter((row) => row.type === "channel")
            .map((row) => row.value)
        );
      }
    } catch {
      // Plain @handles and raw channel IDs are valid non-URL inputs.
    }

    return [...new Set(directMatches.map((id) => id.trim()).filter(Boolean))];
  }

  private extractYouTubeHandle(value: string): string | null {
    const text = value.trim();
    if (!text) {
      return null;
    }
    if (/^@[\w.-]+$/u.test(text)) {
      return text;
    }

    try {
      const parsed = new URL(text);
      if (!this.isYouTubeHost(parsed.hostname)) {
        return null;
      }
      const handleSegment = parsed.pathname.split("/").find((segment) => segment.startsWith("@"));
      return handleSegment && /^@[\w.-]+$/u.test(handleSegment) ? handleSegment : null;
    } catch {
      return null;
    }
  }

  private async resolveYouTubeHandleToChannelId(handle: string): Promise<string> {
    const url = `https://www.youtube.com/${encodeURIComponent(handle).replace("%40", "@")}`;
    const response = await this.fetcher(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 Holoshelf personal local channel resolver",
        Accept: "text/html,application/xhtml+xml"
      }
    });
    if (!response.ok) {
      throw new Error(`YouTube handle lookup failed with HTTP ${response.status}`);
    }

    const html = await response.text();
    const resolvedHandle = this.extractCanonicalYouTubeHandleFromHtml(html);
    if (resolvedHandle && resolvedHandle.toLowerCase() !== handle.toLowerCase()) {
      throw new Error(`YouTube resolved ${handle} to ${resolvedHandle}; use the exact channel URL or channel ID instead.`);
    }

    const channelId = this.extractChannelIdFromYouTubeChannelHtml(html);
    if (!channelId) {
      throw new Error(`Could not find a channel id for ${handle}`);
    }
    return channelId;
  }

  private isYouTubeHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^www\./, "");
    return host === "youtube.com" || host.endsWith(".youtube.com");
  }

  private extractCanonicalYouTubeHandleFromHtml(html: string): string | null {
    const handleMatches = [
      html.match(/"ownerUrls":\["(?:https?:)?\/\/(?:www\.)?youtube\.com\/(@[\w.-]+)"\]/u),
      html.match(/"vanityChannelUrl":"(?:https?:)?\/\/(?:www\.)?youtube\.com\/(@[\w.-]+)"/u),
      html.match(/<link rel="canonical" href="(?:https?:)?\/\/(?:www\.)?youtube\.com\/(@[\w.-]+)"/u)
    ];
    return handleMatches.find((match) => match?.[1])?.[1] ?? null;
  }

  private extractChannelIdFromYouTubeChannelHtml(html: string): string | null {
    const metadataMatches = [
      html.match(/"metadata":\{"channelMetadataRenderer":\{[\s\S]*?"externalId":"(UC[^"]+)"/u),
      html.match(/"channelMetadataRenderer":\{[\s\S]*?"externalId":"(UC[^"]+)"/u),
      html.match(/<meta itemprop="channelId" content="(UC[^"]+)"/u)
    ];
    const metadataId = metadataMatches.find((match) => match?.[1])?.[1];
    if (metadataId) {
      return metadataId;
    }

    return (
      html.match(/"externalId":"(UC[^"]+)"/u)?.[1] ??
      html.match(/"browseId":"(UC[^"]+)"/u)?.[1] ??
      html.match(/"channelId":"(UC[^"]+)"/u)?.[1] ??
      null
    );
  }

  private slugifyTalent(value: string): string {
    return value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .replace(/-+/g, "-") || "custom-talent";
  }

  private createHolodexClient(input: {
    maxRequestsPerWindow?: number | null;
    requestWindowMs?: number | null;
  } = {}): HolodexApiClient {
    const apiKey = this.getApiKey();
    const maxRequests = Math.max(1, Math.round(input.maxRequestsPerWindow ?? HOLODEX_FULL_REFRESH_RATE_LIMIT.maxRequests));
    const windowMs = Math.max(1_000, Math.round(input.requestWindowMs ?? HOLODEX_FULL_REFRESH_RATE_LIMIT.windowMs));
    if (!this.refreshClient || this.refreshClient.apiKey !== apiKey ||
      this.refreshClient.maxRequests !== maxRequests || this.refreshClient.windowMs !== windowMs) {
      this.refreshClient = {
        apiKey, maxRequests, windowMs,
        client: new HolodexApiClient(apiKey, this.fetcher, {
          ...HOLODEX_FULL_REFRESH_RATE_LIMIT, maxRequests, windowMs,
          onRateLimitWait: (waitMs) => this.reportProgress(`Holodex quota cooldown: waiting ${(waitMs / 1000).toFixed(1)}s`),
          onServerRetry: (status, waitMs) => this.reportProgress(
            `Holodex ${status === 522 ? "connection timeout" : "server error"} (HTTP ${status}). Retrying in ${(waitMs / 1000).toFixed(1)}s.`
          )
        }, this.responseCache)
      };
    }
    return this.refreshClient.client;
  }

  private getApiKey(): string | null {
    return this.apiKeyOverride ?? (this.database.getSettings()[HOLODEX_API_KEY_SETTING]?.trim() || null);
  }

  private async refreshChannelsWithClient(
    client: HolodexApiClient
  ): Promise<{ refreshedChannels: number; classifiedChannels: number; updatedAt: string }> {
    const channels: HolodexChannelRecord[] = [];
    let pageSize = HOLODEX_RELEASE_CHANNEL_PAGE_SIZE;
    const rawIds = new Set<string>();
    for (let offset = 0; ;) {
      let result;
      try {
        result = await client.fetchChannelsPageWithCount({ org: "Hololive", type: "vtuber", offset, limit: pageSize });
      } catch (error) {
        if (offset !== 0 || pageSize <= HOLODEX_CHANNEL_PAGE_SIZE || !(error instanceof Error) || !/\bHTTP (400|413|422)\b/.test(error.message)) throw error;
        pageSize = HOLODEX_CHANNEL_PAGE_SIZE;
        this.reportProgress("Holodex rejected larger channel pages; using 50-channel pages");
        continue;
      }
      const { channels: page, rawCount } = result;
      if (rawCount > pageSize) throw new HolodexCatalogCoverageError("Holodex returned too many channels for a page");
      for (const id of result.rawIds) {
        if (rawIds.has(id)) throw new HolodexCatalogCoverageError("Holodex channel pagination repeated a channel");
        rawIds.add(id);
      }
      channels.push(...page);
      if (rawCount === 0) break;
      // Older servers can silently clamp to the documented 50-channel limit.
      // Continue at that raw offset, even when all previously known channels
      // were already returned: later pages can contain newly added channels.
      if (rawCount < pageSize) {
        if (pageSize <= HOLODEX_CHANNEL_PAGE_SIZE || rawCount !== HOLODEX_CHANNEL_PAGE_SIZE) break;
        pageSize = HOLODEX_CHANNEL_PAGE_SIZE;
      }
      offset += rawCount;
    }

    const fetchedChannelIds = new Set(channels.map((channel) => channel.id));
    const storedChannels = new Map(this.database.listHololiveChannels().map((channel) => [channel.id, channel]));
    const idolsById = new Map(this.database.listHololiveIdols().map((idol) => [idol.id, idol]));
    for (const link of this.database
      .listHololiveIdolMainChannels()
      .sort((left, right) => left.youtubeChannelId.localeCompare(right.youtubeChannelId))) {
      if (fetchedChannelIds.has(link.youtubeChannelId)) {
        continue;
      }
      const storedChannel = storedChannels.get(link.youtubeChannelId);
      if (
        storedChannel &&
        storedChannel.name !== idolsById.get(link.idolId)?.displayName &&
        (storedChannel.subscriberCount !== null || storedChannel.videoCount !== null || storedChannel.clipCount !== null)
      ) {
        continue;
      }

      try {
        const channel = await client.fetchChannel(link.youtubeChannelId);
        if (channel) {
          channels.push(channel);
          fetchedChannelIds.add(channel.id);
        }
      } catch (error) {
        if (this.isHolodexRateLimitError(error)) {
          break;
        }
        throw error;
      }
    }

    return this.database.refreshHolodexChannels(channels);
  }

  private isHolodexRateLimitError(error: unknown): boolean {
    return error instanceof Error && /\bHTTP 429\b/.test(error.message);
  }

  private normalizePageItems(
    items: Parameters<typeof normalizeHolodexSearchItem>[0]["item"][],
    searchUrl: string | undefined,
    pageNumber: number,
    rows: ReturnType<typeof parseHolodexSearchUrl>["rows"]
  ): HolodexVideoRecord[] {
    const fallbackOrg = rows.find((row) => row.type === "org")?.value;
    const pageUrl = buildHolodexPageUrl(searchUrl ?? HOLODEX_DEFAULT_SEARCH_URL, pageNumber);

    return items
      .map((item, index) =>
        normalizeHolodexSearchItem({
          item,
          sourcePage: pageNumber,
          positionOnPage: index + 1,
          sourcePageUrl: pageUrl,
          fallbackOrg
        })
      )
      .filter((record): record is HolodexVideoRecord => Boolean(record));
  }

  private async fetchDetailsForRows(
    client: HolodexApiClient,
    youtubeVideoIds: string[],
    input: { includeRelationships: boolean }
  ): Promise<Record<string, HolodexVideoDetail>> {
    const uniqueVideoIds = [...new Set(youtubeVideoIds.map((videoId) => videoId.trim()).filter(Boolean))].sort();
    const details: Record<string, HolodexVideoDetail> = {};
    const cachedDetails = this.database.listHolodexDetailCache(uniqueVideoIds);
    const missingVideoIds: string[] = [];

    for (const videoId of uniqueVideoIds) {
      const cachedDetail = cachedDetails[videoId];
      if (cachedDetail && (!input.includeRelationships || cachedDetail.relationshipsLoaded)) {
        details[videoId] = cachedDetail;
      } else {
        missingVideoIds.push(videoId);
      }
    }

    if (uniqueVideoIds.length > 0) {
      this.reportProgress(
        `Holodex details: ${Object.keys(details).length} cached, ${missingVideoIds.length} to fetch`
      );
    }

    let completed = 0;
    const fetched = await mapConcurrent(missingVideoIds, this.concurrency, async (videoId) => {
      const detail = await client.fetchVideoDetail(videoId, { includeRelationships: input.includeRelationships });
      completed += 1;
      if (completed === missingVideoIds.length || completed % 25 === 0) {
        this.reportProgress(`Fetched Holodex details ${completed}/${missingVideoIds.length}`);
      }
      return detail;
    });
    missingVideoIds.forEach((videoId, index) => { details[videoId] = fetched[index]; });

    return details;
  }

  private async fetchOfficialMusicVideoRecords(
    client: HolodexApiClient,
    input: {
      includeRelationships: boolean;
      pageLimit: number | null;
      pageSize: number;
    }
  ): Promise<{ records: HolodexVideoRecord[]; detailCache: Record<string, HolodexVideoDetail> }> {
    const records: HolodexVideoRecord[] = [];
    const detailCache: Record<string, HolodexVideoDetail> = {};
    const requestedPageSize = Math.min(Math.max(Math.round(input.pageSize), 1), HOLODEX_RELEASE_PAGE_SIZE);
    const requestedPageLimit = input.pageLimit ? Math.max(1, Math.round(input.pageLimit)) : null;

    for (const topicId of HOLODEX_MUSIC_TOPICS) {
      for (const videoType of HOLODEX_VIDEO_TYPES) {
        const fetchFirstPage = (pageSize: number) => client.fetchVideosPage({
          topicId, videoType, pageNumber: 1, pageSize, includeRelationships: input.includeRelationships
        });
        let requestedSize = requestedPageSize;
        let firstPage;
        try {
          firstPage = await fetchFirstPage(requestedSize);
        } catch (error) {
          if (requestedSize <= 50 || !(error instanceof Error) || !/\bHTTP (400|413|422)\b/.test(error.message)) throw error;
          requestedSize = 50;
          this.reportProgress(`Holodex rejected larger ${topicId} pages; using 50-video pages`);
          firstPage = await fetchFirstPage(requestedSize);
        }
        // Use the actual first-page size if the server caps a requested large
        // page. Offsets must follow what was returned, never assume the cap.
        const pageSize = firstPage.total > 0 ? firstPage.items.length : requestedSize;
        if (pageSize < 1 || pageSize > requestedSize || firstPage.items.length > firstPage.total) {
          throw new HolodexCatalogCoverageError(`Holodex ${topicId} returned an invalid first page size`);
        }
        const pageCount = Math.max(1, Math.ceil(firstPage.total / pageSize));
        const lastPage = Math.min(pageCount, requestedPageLimit ?? pageCount);
        this.reportProgress(`Holodex song uploads ${topicId}: ${firstPage.total} row(s), ${lastPage}/${pageCount} page(s)`);
        const pageNumbers = Array.from({ length: lastPage - 1 }, (_, index) => index + 2);
        let completedPages = 1;
        const pages = await mapConcurrent(pageNumbers, this.concurrency, async (pageNumber) => {
          const page = await client.fetchVideosPage({
            topicId,
            videoType,
            pageNumber,
            pageSize,
            includeRelationships: input.includeRelationships
          });
          completedPages += 1;
          if (completedPages === lastPage || completedPages % 10 === 0) {
            this.reportProgress(`Fetched Holodex song uploads ${topicId}: ${completedPages}/${lastPage} pages`);
          }
          return page;
        });
        const returnedIds = new Set<string>();
        for (const [pageIndex, page] of [firstPage, ...pages].entries()) {
          if (page.total !== firstPage.total || page.items.length !== Math.min(pageSize, firstPage.total - pageIndex * pageSize)) {
            throw new HolodexCatalogCoverageError(`Holodex ${topicId} changed or truncated during pagination; retry the full refresh`);
          }
          for (const item of page.items) {
            if (typeof item?.id !== "string" || !item.id.trim() || returnedIds.has(item.id) ||
                item.type !== videoType || item.topic_id !== topicId) {
              throw new HolodexCatalogCoverageError(`Holodex ${topicId} returned an invalid, duplicate, or out-of-scope video`);
            }
            returnedIds.add(item.id);
          }
          this.collectOfficialMusicVideoPage(page.items, {
            records, detailCache, topicId, videoType, pageNumber: pageIndex + 1,
            includeRelationships: input.includeRelationships
          });
        }
        this.reportProgress(`Verified Holodex ${topicId}: ${returnedIds.size}/${firstPage.total} unique uploads (${pageSize} per page)`);
        this.refreshCoverage[topicId] = {
          total: firstPage.total, fetched: returnedIds.size, pages: lastPage, pageSize,
          complete: returnedIds.size === firstPage.total
        };
      }
    }

    return {
      records: [...new Map(records.map((record) => [record.youtubeVideoId, record])).values()],
      detailCache
    };
  }

  private async fetchCustomTalentMusicRecords(
    client: HolodexApiClient,
    input: {
      includeRelationships: boolean;
      pageLimit: number | null;
      pageSize: number;
    }
  ): Promise<{ records: HolodexVideoRecord[]; detailCache: Record<string, HolodexVideoDetail> }> {
    const records: HolodexVideoRecord[] = [];
    const detailCache: Record<string, HolodexVideoDetail> = {};
    const uniqueChannels = [
      ...new Map(this.database.listHololiveCustomTalentMainChannels().map((link) => [link.youtubeChannelId, link])).values()
    ];

    for (const link of uniqueChannels) {
      const result = await this.fetchCustomChannelMusicRecords(client, link.youtubeChannelId, input);
      records.push(...result.records);
      Object.assign(detailCache, result.detailCache);
    }

    return { records, detailCache };
  }

  private async fetchCustomChannelMusicRecords(
    client: HolodexApiClient,
    channelId: string,
    input: {
      includeRelationships: boolean;
      pageLimit: number | null;
      pageSize: number;
    }
  ): Promise<{ records: HolodexVideoRecord[]; detailCache: Record<string, HolodexVideoDetail> }> {
    const records: HolodexVideoRecord[] = [];
    const detailCache: Record<string, HolodexVideoDetail> = {};
    const pageSize = Math.min(Math.max(Math.round(input.pageSize), 1), 50);

    for (const topicId of HOLODEX_MUSIC_TOPICS) {
      const rows = [
        { type: "topic", value: topicId, text: topicId },
        { type: "channel", value: channelId, text: channelId }
      ];
      const firstPage = await client.fetchSearchPage({
        rows,
        pageNumber: 1,
        pageSize
      });
      const pageCount = Math.max(1, Math.ceil(firstPage.total / pageSize));
      const lastPage = Math.min(pageCount, input.pageLimit ? Math.max(1, Math.round(input.pageLimit)) : pageCount);
      records.push(...this.normalizePageItems(firstPage.items, undefined, 1, rows));
      this.reportProgress(`Holodex custom ${channelId}/${topicId}: ${firstPage.total} row(s), ${lastPage}/${pageCount} page(s)`);

      for (let pageNumber = 2; pageNumber <= lastPage; pageNumber += 1) {
        const page = await client.fetchSearchPage({
          rows,
          pageNumber,
          pageSize
        });
        records.push(...this.normalizePageItems(page.items, undefined, pageNumber, rows));
      }
    }

    const recent = await this.fetchRecentCustomChannelLikelyMusicRecordsBestEffort(client, channelId, {
      pageSize,
      pageLimit: input.pageLimit
    });
    if (recent.records.length > 0) {
      this.reportProgress(`Holodex custom ${channelId}: recent scan found ${recent.records.length} likely untagged song(s)`);
    }
    records.push(...recent.records);

    const rowsForDetails = makeCatalogRowsFromRecords(records);
    Object.assign(
      detailCache,
      await this.fetchDetailsForRows(client, rowsForDetails.map((row) => row.youtubeVideoId), {
        includeRelationships: input.includeRelationships
      })
    );

    return {
      records: [...new Map(records.map((record) => [record.youtubeVideoId, record])).values()],
      detailCache
    };
  }

  private async fetchRecentCustomChannelLikelyMusicRecordsBestEffort(
    client: HolodexApiClient,
    channelId: string,
    input: {
      pageLimit: number | null;
      pageSize: number;
    }
  ): Promise<{ records: HolodexVideoRecord[] }> {
    let didTimeout = false;
    let timeoutId: NodeJS.Timeout | null = null;
    const emptyResult = { records: [] };
    const scanPromise = this.fetchRecentCustomChannelLikelyMusicRecords(client, channelId, input).catch((error) => {
      if (!didTimeout) {
        this.reportProgress(
          `Holodex custom ${channelId}: recent scan skipped (${error instanceof Error ? error.message : "unknown error"})`
        );
      }
      return emptyResult;
    });
    const timeoutPromise = new Promise<{ records: HolodexVideoRecord[] }>((resolve) => {
      timeoutId = setTimeout(() => {
        didTimeout = true;
        this.reportProgress(`Holodex custom ${channelId}: recent scan skipped after 10s`);
        resolve(emptyResult);
      }, CUSTOM_CHANNEL_RECENT_MUSIC_TIMEOUT_MS);
    });

    const result = await Promise.race([scanPromise, timeoutPromise]);
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    return result;
  }

  private async fetchRecentCustomChannelLikelyMusicRecords(
    client: HolodexApiClient,
    channelId: string,
    input: {
      pageLimit: number | null;
      pageSize: number;
    }
  ): Promise<{ records: HolodexVideoRecord[] }> {
    const records: HolodexVideoRecord[] = [];
    const pageLimit = Math.min(
      Math.max(1, Math.round(input.pageLimit ?? CUSTOM_CHANNEL_RECENT_MUSIC_PAGE_LIMIT)),
      CUSTOM_CHANNEL_RECENT_MUSIC_PAGE_LIMIT
    );
    const pageSize = Math.min(input.pageSize, CUSTOM_CHANNEL_RECENT_MUSIC_PAGE_SIZE);

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await client.fetchChannelVideos({
        channelId,
        type: "videos",
        pageNumber,
        pageSize,
        includeRelationships: false
      });
      const normalized = this.normalizePageItems(page.items, undefined, pageNumber, [{ type: "channel", value: channelId }]);
      for (const record of normalized) {
        if (record.topicId === "Original_Song" || record.topicId === "Music_Cover") {
          continue;
        }

        const inferredTopic = this.inferCustomChannelMusicTopic(record);
        if (!inferredTopic) {
          continue;
        }
        records.push({ ...record, topicId: inferredTopic });
      }

      if (page.items.length < pageSize) {
        break;
      }
    }

    return {
      records: [...new Map(records.map((record) => [record.youtubeVideoId, record])).values()]
    };
  }

  private inferCustomChannelMusicTopic(record: HolodexVideoRecord): HololiveMusicTopic | null {
    const title = record.title.trim();
    const normalizedTitle = title.normalize("NFKC").toLowerCase();
    if (!title || record.itemType !== "stream" || record.status === "missing") {
      return null;
    }

    if (
      /(\u6b4c\u67a0|\u96d1\u8ac7|\u8010\u4e45|\u914d\u4fe1|\u540c\u6642\u8996\u8074|\u304a\u77e5\u3089\u305b|\u544a\u77e5)/u.test(title)
    ) {
      return null;
    }

    if (/(\u30ab\u30d0\u30fc|\u6b4c\u3063\u3066\u307f\u305f)/u.test(title)) {
      return "Music_Cover";
    }

    if (
      /(#?vocaduo|#?\u30dc\u30ab\u30c7\u30e5\u30aa|\u30aa\u30ea\u30b8\u30ca\u30eb(?:\u66f2|\u30bd\u30f3\u30b0)?|\u30aa\u30ea\u66f2|\u697d\u66f2|\u30df\u30e5\u30fc\u30b8\u30c3\u30af\u30d3\u30c7\u30aa)/iu.test(title)
    ) {
      return "Original_Song";
    }

    if (
      /\b(karaoke|singing\s+stream|free\s+chat|schedule|watchalong|gameplay|zatsudan|asmr)\b/iu.test(normalizedTitle) ||
      /(歌枠|雑談|耐久|配信|同時視聴|お知らせ|告知)/u.test(title)
    ) {
      return null;
    }

    if (/\b(cover|covered\s+by|歌ってみた)\b/iu.test(normalizedTitle) || /(カバー|歌ってみた)/u.test(title)) {
      return "Music_Cover";
    }

    if (
      /\b(original\s+song|official\s+(?:music\s+)?video|music\s+video|voca\s*duo|vocaduo)\b/iu.test(normalizedTitle) ||
      /(#?vocaduo|#?ボカデュオ|オリジナル(?:曲|ソング)?|オリ曲|楽曲|ミュージックビデオ)/iu.test(title)
    ) {
      return "Original_Song";
    }

    if (/\s\/\s/u.test(title) && !/\b(cover|covered\s+by)\b/iu.test(normalizedTitle)) {
      return "Original_Song";
    }

    return null;
  }

  private collectOfficialMusicVideoPage(
    items: Parameters<typeof normalizeHolodexSearchItem>[0]["item"][],
    input: {
      records: HolodexVideoRecord[];
      detailCache: Record<string, HolodexVideoDetail>;
      topicId: (typeof HOLODEX_MUSIC_TOPICS)[number];
      videoType: (typeof HOLODEX_VIDEO_TYPES)[number];
      pageNumber: number;
      includeRelationships: boolean;
    }
  ): void {
    const sourcePageUrl = `https://holodex.net/api/v2/videos?org=Hololive&topic=${encodeURIComponent(input.topicId)}&type=${input.videoType}`;

    items.forEach((item, index) => {
      const record = normalizeHolodexSearchItem({
        item,
        sourcePage: input.pageNumber,
        positionOnPage: index + 1,
        sourcePageUrl,
        fallbackOrg: "Hololive"
      });
      if (!record) {
        return;
      }

      input.records.push(record);
      input.detailCache[record.youtubeVideoId] = normalizeHolodexVideoItemDetail(
        record.youtubeVideoId,
        item,
        input.includeRelationships
      );
    });
  }

  private filterRowsToKnownHolodexChannels(
    rows: HolodexCatalogRow[],
    collabChannelIdsByVideoId: Map<string, Set<string>>
  ): HolodexCatalogRow[] {
    const knownChannelIds = new Set(
      this.database
        .listHololiveChannels()
        .filter((channel) => channel.kind !== "unknown")
        .map((channel) => channel.id)
    );

    return rows.filter((row) => {
      const uploaderChannelId = row.channelId?.trim() ?? "";
      if (uploaderChannelId && knownChannelIds.has(uploaderChannelId)) {
        return true;
      }

      return [...(collabChannelIdsByVideoId.get(row.youtubeVideoId) ?? [])].some((channelId) =>
        knownChannelIds.has(channelId)
      );
    });
  }

  private async fetchCollabMusicRecords(
    client: HolodexApiClient,
    input: {
      includeRelationships: boolean;
      pageLimit: number | null;
      collabChannelIdsByVideoId: Map<string, Set<string>>;
      channelLinks?: Array<{ idolId: string; youtubeChannelId: string }>;
      detailCache?: Record<string, HolodexVideoDetail>;
    }
  ): Promise<HolodexVideoRecord[]> {
    const records: HolodexVideoRecord[] = [];
    const pageLimit = Math.max(1, Math.round(input.pageLimit ?? 1));

    const uniqueLinks = [
      ...new Map((input.channelLinks ?? this.database.listHololiveIdolMainChannels()).map((link) => [link.youtubeChannelId, link])).values()
    ];

    let completedChannels = 0;
    this.reportProgress(`Fetching Holodex collaborations for ${uniqueLinks.length} channel(s)`);
    const channelRecords = await mapConcurrent(uniqueLinks, this.concurrency, async (link) => {
      const linkedRecords: HolodexVideoRecord[] = [];
      const linkedDetails: Record<string, HolodexVideoDetail> = {};
      for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
        const page = await client.fetchChannelVideos({
          channelId: link.youtubeChannelId,
          type: "collabs",
          pageNumber,
          includeRelationships: input.includeRelationships
        });
        const normalized = this.normalizePageItems(page.items, undefined, pageNumber, [
          { type: "channel", value: link.youtubeChannelId }
        ]);
        const itemsById = new Map(page.items.map((item) => [item.id, item]));
        for (const record of normalized) {
          if (record.topicId !== "Original_Song" && record.topicId !== "Music_Cover") {
            continue;
          }
          linkedRecords.push(record);
          const item = itemsById.get(record.youtubeVideoId);
          // Some responses omit requested include fields. Preserve the existing
          // cache/detail-fetch fallback rather than treating sparse data as complete.
          if (item && input.includeRelationships && item.description !== undefined &&
            (Array.isArray(item.songs) || item.songs === null) &&
            (Array.isArray(item.mentions) || item.mentions === null)) {
            linkedDetails[record.youtubeVideoId] = normalizeHolodexVideoItemDetail(record.youtubeVideoId, item, true);
          }
        }

        if (page.items.length < HOLODEX_CHANNEL_PAGE_SIZE) {
          break;
        }
      }
      completedChannels += 1;
      if (completedChannels === uniqueLinks.length || completedChannels % 10 === 0) {
        this.reportProgress(`Fetched Holodex collaborations ${completedChannels}/${uniqueLinks.length} channels`);
      }
      return { link, records: linkedRecords, details: linkedDetails };
    });
    for (const result of channelRecords) {
      records.push(...result.records);
      for (const record of result.records) {
        const id = record.youtubeVideoId;
        input.collabChannelIdsByVideoId.set(id, input.collabChannelIdsByVideoId.get(id) ?? new Set());
        input.collabChannelIdsByVideoId.get(id)?.add(result.link.youtubeChannelId);
        if (input.detailCache && !input.detailCache[id] && result.details[id]) {
          input.detailCache[id] = result.details[id];
        }
      }
    }

    return records;
  }
}
