import {
  HOLODEX_DEFAULT_LANGS,
  HOLODEX_DEFAULT_PAGE_SIZE,
  HOLODEX_DEFAULT_SEARCH_URL,
  HOLODEX_DEFAULT_TARGETS,
  HOLODEX_DETAIL_API_URL,
  HOLODEX_CHANNEL_PAGE_SIZE,
  HOLODEX_CHANNELS_API_URL,
  HOLODEX_SEARCH_API_URL,
  isExcludedHolodexChannelId,
  type HolodexChannelApiRecord,
  type HolodexChannelRecord,
  type HolodexMentionedChannel,
  type HolodexParsedSearch,
  type HolodexCatalogRow,
  type HolodexSearchFilterRow,
  type HolodexSearchItem,
  type HolodexSearchPayload,
  type HolodexVideoDetail,
  type HolodexVideoRecord
} from "./types";
import Papa from "papaparse";
import { normalizeVideoDetail, parseDuration } from "./cleanup";

export class HolodexQueryError extends Error {}
export class HolodexCatalogCoverageError extends Error {}

const HOLODEX_USER_AGENT = "Holoshelf personal local Holodex catalog";
const PROVIDED_TO_YOUTUBE_PREFIX = "Provided to YouTube by";
const HOLODEX_VIDEO_INCLUDE_FIELDS = ["mentions", "songs", "description"] as const;
export const HOLODEX_RELEASE_PAGE_SIZE = 5_000;
export const HOLODEX_RELEASE_CHANNEL_PAGE_SIZE = 500;

type HolodexChannelPageInput = { offset?: number; limit?: number; org?: string; type?: "vtuber" | "subber" };

type HolodexClientRateLimit = {
  maxRequests: number;
  windowMs: number;
  maxRetries?: number;
  requestTimeoutMs?: number;
  onRateLimitWait?: (waitMs: number) => void;
  onServerRetry?: (status: number, waitMs: number) => void;
};

export interface HolodexResponseCache {
  read(url: string, init: RequestInit): Promise<Response | null>;
  write(url: string, init: RequestInit, response: Response): Promise<void>;
  discard?(): void | Promise<void>;
}

export function parseHolodexSearchUrl(searchUrl = HOLODEX_DEFAULT_SEARCH_URL): HolodexParsedSearch {
  const parsed = new URL(searchUrl);
  const qValue = parsed.searchParams.get("q") ?? "";

  if (!qValue.trim()) {
    throw new HolodexQueryError("The Holodex URL is missing the q= search definition.");
  }

  const parsedRows = Papa.parse<Record<string, string>>(qValue, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (header) => header.trim()
  });

  if (parsedRows.errors.length > 0) {
    throw new HolodexQueryError(parsedRows.errors[0].message);
  }

  if (!parsedRows.meta.fields?.includes("type") || !parsedRows.meta.fields.includes("value")) {
    throw new HolodexQueryError("The Holodex q= payload is empty or malformed.");
  }

  const rows = parsedRows.data
    .map((row): HolodexSearchFilterRow => ({
      type: row.type?.trim() ?? "",
      value: row.value?.trim() ?? "",
      text: row.text?.trim() || undefined
    }))
    .filter((row) => row.type && row.value);
  const page = Number.parseInt(parsed.searchParams.get("page") ?? "1", 10);

  if (!Number.isFinite(page) || page < 1) {
    throw new HolodexQueryError(`Invalid page number in search URL: ${parsed.searchParams.get("page") ?? ""}`);
  }

  return { rows, page };
}

export function buildHolodexPageUrl(searchUrl: string, pageNumber: number): string {
  const parsed = new URL(searchUrl);
  parsed.searchParams.set("page", String(pageNumber));
  return parsed.toString();
}

export function buildHolodexSearchPayload(input: {
  rows: HolodexSearchFilterRow[];
  pageNumber?: number;
  pageSize?: number;
  langs?: string[];
  targets?: string[];
}): HolodexSearchPayload {
  const pageNumber = Math.max(1, Math.round(input.pageNumber ?? 1));
  const pageSize = Math.max(1, Math.round(input.pageSize ?? HOLODEX_DEFAULT_PAGE_SIZE));
  const payload: HolodexSearchPayload = {
    sort: "newest",
    lang: input.langs ?? HOLODEX_DEFAULT_LANGS,
    target: input.targets ?? HOLODEX_DEFAULT_TARGETS,
    conditions: [],
    topic: [],
    vch: [],
    org: [],
    comment: [],
    paginated: true,
    offset: (pageNumber - 1) * pageSize,
    limit: pageSize
  };
  const unsupportedTypes: string[] = [];

  for (const row of input.rows) {
    const filterType = row.type.trim();
    const value = row.value.trim();
    if (!filterType || !value) {
      continue;
    }

    if (filterType === "topic") {
      payload.topic.push(value);
    } else if (filterType === "org") {
      payload.org.push(value);
    } else if (filterType === "channel") {
      payload.vch.push(value);
    } else {
      unsupportedTypes.push(filterType);
    }
  }

  if (unsupportedTypes.length > 0) {
    throw new HolodexQueryError(
      `Unsupported Holodex filter types: ${[...new Set(unsupportedTypes)].sort().join(", ")}`
    );
  }

  return payload;
}

export function normalizeHolodexSearchItem(input: {
  item: HolodexSearchItem;
  sourcePage: number;
  positionOnPage: number;
  sourcePageUrl: string;
  fallbackOrg?: string;
}): HolodexVideoRecord | null {
  const watchId = input.item.id?.trim();
  if (!watchId) {
    return null;
  }

  const channel = input.item.channel ?? {};
  const channelId = channel.id ?? input.item.channel_id ?? "";
  if (isExcludedHolodexChannelId(channel.id)) {
    return null;
  }

  return {
    sourcePage: input.sourcePage,
    positionOnPage: input.positionOnPage,
    sourcePageUrl: input.sourcePageUrl,
    holodexWatchId: watchId,
    holodexWatchUrl: `https://holodex.net/watch/${encodeURIComponent(watchId)}`,
    youtubeVideoId: watchId,
    youtubeUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(watchId)}`,
    title: input.item.title ?? "",
    itemType: input.item.type ?? "",
    status: input.item.status ?? "",
    topicId: input.item.topic_id ?? "",
    channelId,
    channelName: channel.name ?? "",
    channelEnglishName: channel.english_name ?? "",
    channelType: channel.type ?? "",
    channelOrg: channel.org ?? input.fallbackOrg ?? "",
    channelSuborg: channel.suborg ?? "",
    publishedAt: input.item.published_at ?? "",
    duration: parseDuration(input.item.duration)
  };
}

export function makeCatalogRowsFromRecords(records: HolodexVideoRecord[]): HolodexCatalogRow[] {
  const rowsById = new Map<string, HolodexCatalogRow>();
  for (const record of records) {
    if (record.itemType && record.itemType !== "stream") {
      continue;
    }
    if (record.topicId !== "Original_Song" && record.topicId !== "Music_Cover") {
      continue;
    }
    if (!rowsById.has(record.youtubeVideoId)) {
      rowsById.set(record.youtubeVideoId, {
        youtubeVideoId: record.youtubeVideoId,
        youtubeUrl: record.youtubeUrl,
        title: record.title,
        status: record.status,
        topicId: record.topicId,
        channelId: record.channelId,
        channelName: record.channelName,
        publishedAt: record.publishedAt
      });
    }
  }
  return [...rowsById.values()];
}

export function parseHolodexCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value);
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number.parseInt(value.replace(/,/g, ""), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

export function normalizeHolodexChannel(channel: HolodexChannelApiRecord | null | undefined): HolodexChannelRecord | null {
  const id = channel?.id?.trim();
  if (!id || isExcludedHolodexChannelId(id)) {
    return null;
  }

  return {
    id,
    name: channel?.name?.trim() ?? "",
    englishName: channel?.english_name?.trim() ?? "",
    type: channel?.type?.trim() ?? "",
    org: channel?.org?.trim() ?? "",
    group: channel?.group?.trim() ?? "",
    photoUrl: channel?.photo?.trim() ?? "",
    twitter: channel?.twitter?.trim() ?? "",
    videoCount: parseHolodexCount(channel?.video_count),
    subscriberCount: parseHolodexCount(channel?.subscriber_count),
    clipCount: parseHolodexCount(channel?.clip_count),
    publishedAt: channel?.published_at?.trim() ?? "",
    inactive: Boolean(channel?.inactive)
  };
}

function normalizeMentionedChannel(channel: HolodexChannelApiRecord | null | undefined): HolodexMentionedChannel | null {
  const id = channel?.id?.trim();
  if (!id || isExcludedHolodexChannelId(id)) {
    return null;
  }

  return {
    channelId: id,
    name: channel?.name?.trim() ?? "",
    englishName: channel?.english_name?.trim() ?? "",
    type: channel?.type?.trim() ?? "",
    photoUrl: channel?.photo?.trim() ?? "",
    org: channel?.org?.trim() ?? ""
  };
}

function normalizeVideoDetailBody(videoId: string, body: {
  channel?: HolodexChannelApiRecord | null;
  channel_id?: string | null;
  duration?: number | string | null;
  original_channel_id?: string | null;
  description?: string | null;
  songs?: Array<{ name?: string | null }> | number | null;
  mentions?: HolodexChannelApiRecord[] | null;
}, relationshipsLoaded: boolean): HolodexVideoDetail {
  const channel = normalizeHolodexChannel(body.channel);
  const songs = Array.isArray(body.songs) ? body.songs : [];

  return normalizeVideoDetail(videoId, {
    youtubeVideoId: videoId,
    channelId: channel?.id ?? body.channel_id ?? "",
    duration: parseDuration(body.duration),
    originalChannelId: body.original_channel_id ?? "",
    providedToYoutube: (body.description ?? "").startsWith(PROVIDED_TO_YOUTUBE_PREFIX),
    description: body.description ?? "",
    songNames: songs
      .map((song) => song.name?.trim() ?? "")
      .filter(Boolean),
    channel,
    mentions: (body.mentions ?? [])
      .map((mention) => normalizeMentionedChannel(mention))
      .filter((mention): mention is HolodexMentionedChannel => Boolean(mention)),
    relationshipsLoaded
  });
}

export function normalizeHolodexVideoItemDetail(
  videoId: string,
  item: HolodexSearchItem,
  relationshipsLoaded: boolean
): HolodexVideoDetail {
  return normalizeVideoDetailBody(videoId, item, relationshipsLoaded);
}

export class HolodexApiClient {
  private requestTimestamps: number[] = [];
  private retryAfterUntil = 0;
  private serverRetryUntil = 0;
  private requestCount = 0;
  private retryCount = 0;
  private announcedWaitUntil = 0;
  private quotaWaiters = 0;
  private quotaWaitStartedAt = 0;
  private quotaWaitMs = 0;

  getRequestMetrics(): { requests: number; retries: number } {
    return { requests: this.requestCount, retries: this.retryCount };
  }

  getQuotaWaitMs(): number {
    return this.quotaWaitMs + (this.quotaWaiters > 0 ? Date.now() - this.quotaWaitStartedAt : 0);
  }

  constructor(
    private readonly apiKey: string | null = null,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly rateLimit: HolodexClientRateLimit | null = null,
    private readonly responseCache: HolodexResponseCache | null = null
  ) {}

  async fetchSearchPage(input: {
    searchUrl?: string;
    rows: HolodexSearchFilterRow[];
    pageNumber: number;
    pageSize?: number;
    langs?: string[];
    targets?: string[];
  }): Promise<{ items: HolodexSearchItem[]; total: number }> {
    const pageUrl = buildHolodexPageUrl(input.searchUrl ?? HOLODEX_DEFAULT_SEARCH_URL, input.pageNumber);
    const payload = buildHolodexSearchPayload(input);
    const response = await this.request(HOLODEX_SEARCH_API_URL, {
      method: "POST",
      headers: this.headers({
        Referer: pageUrl,
        Origin: "https://holodex.net",
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`Holodex search request failed with HTTP ${response.status}: ${await response.text()}`);
    }

    const body = (await response.json()) as { items?: HolodexSearchItem[]; total?: number };
    return {
      items: Array.isArray(body.items) ? body.items : [],
      total: Number(body.total ?? 0)
    };
  }

  async fetchChannelsPage(input: HolodexChannelPageInput = {}): Promise<HolodexChannelRecord[]> {
    return (await this.fetchChannelsPageWithCount(input)).channels;
  }

  async fetchChannelsPageWithCount(input: HolodexChannelPageInput = {}): Promise<{ channels: HolodexChannelRecord[]; rawCount: number; rawIds: string[] }> {
    const url = new URL(HOLODEX_CHANNELS_API_URL);
    url.searchParams.set("offset", String(Math.max(0, Math.round(input.offset ?? 0))));
    url.searchParams.set("limit", String(Math.min(Math.max(Math.round(input.limit ?? HOLODEX_CHANNEL_PAGE_SIZE), 1), HOLODEX_RELEASE_CHANNEL_PAGE_SIZE)));
    if (input.org) {
      url.searchParams.set("org", input.org);
    }
    if (input.type) {
      url.searchParams.set("type", input.type);
    }

    const response = await this.request(url.toString(), {
      headers: this.headers({ Referer: "https://holodex.net/", Origin: "https://holodex.net" })
    });

    if (!response.ok) {
      throw new Error(`Holodex channel list request failed with HTTP ${response.status}: ${await response.text()}`);
    }

    const body = (await response.json()) as HolodexChannelApiRecord[];
    if (!Array.isArray(body)) throw new HolodexCatalogCoverageError("Holodex channel page has invalid records");
    const rawIds = body.map(channel => {
      if (!channel || typeof channel.id !== "string" || !channel.id.trim()) {
        throw new HolodexCatalogCoverageError("Holodex channel page has invalid records");
      }
      return channel.id;
    });
    const channels = body
      .map((channel) => normalizeHolodexChannel(channel))
      .filter((channel): channel is HolodexChannelRecord => Boolean(channel));
    return { channels, rawCount: body.length, rawIds };
  }

  async fetchChannel(channelId: string): Promise<HolodexChannelRecord | null> {
    const response = await this.request(`${HOLODEX_CHANNELS_API_URL}/${encodeURIComponent(channelId)}`, {
      headers: this.headers({ Referer: "https://holodex.net/", Origin: "https://holodex.net" })
    });

    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Holodex channel request for ${channelId} failed with HTTP ${response.status}: ${await response.text()}`);
    }

    return normalizeHolodexChannel((await response.json()) as HolodexChannelApiRecord);
  }

  async fetchChannelVideos(input: {
    channelId: string;
    type: "collabs" | "videos";
    pageNumber?: number;
    pageSize?: number;
    includeRelationships?: boolean;
  }): Promise<{ items: HolodexSearchItem[]; total: number }> {
    const pageNumber = Math.max(1, Math.round(input.pageNumber ?? 1));
    const pageSize = Math.min(Math.max(Math.round(input.pageSize ?? HOLODEX_CHANNEL_PAGE_SIZE), 1), 50);
    const url = new URL(`${HOLODEX_CHANNELS_API_URL}/${encodeURIComponent(input.channelId)}/${input.type}`);
    url.searchParams.set("paginated", "1");
    url.searchParams.set("offset", String((pageNumber - 1) * pageSize));
    url.searchParams.set("limit", String(pageSize));
    if (input.includeRelationships) {
      url.searchParams.set("include", HOLODEX_VIDEO_INCLUDE_FIELDS.join(","));
    }

    const response = await this.request(url.toString(), {
      headers: this.headers({ Referer: "https://holodex.net/", Origin: "https://holodex.net" })
    });

    if (!response.ok) {
      throw new Error(`Holodex ${input.type} request for ${input.channelId} failed with HTTP ${response.status}: ${await response.text()}`);
    }

    const body = (await response.json()) as { items?: HolodexSearchItem[]; total?: number } | HolodexSearchItem[];
    if (Array.isArray(body)) {
      return { items: body, total: body.length };
    }

    return {
      items: Array.isArray(body.items) ? body.items : [],
      total: Number(body.total ?? 0)
    };
  }

  async fetchVideosPage(input: {
    topicId: "Music_Cover" | "Original_Song";
    videoType: "stream";
    pageNumber?: number;
    pageSize?: number;
    includeRelationships?: boolean;
    org?: string;
  }): Promise<{ items: HolodexSearchItem[]; total: number }> {
    const pageNumber = Math.max(1, Math.round(input.pageNumber ?? 1));
    const pageSize = Math.min(Math.max(Math.round(input.pageSize ?? HOLODEX_CHANNEL_PAGE_SIZE), 1), HOLODEX_RELEASE_PAGE_SIZE);
    const url = new URL(HOLODEX_DETAIL_API_URL);
    url.searchParams.set("paginated", "1");
    url.searchParams.set("offset", String((pageNumber - 1) * pageSize));
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("org", input.org ?? "Hololive");
    url.searchParams.set("topic", input.topicId);
    url.searchParams.set("type", input.videoType);
    url.searchParams.set("sort", "published_at");
    url.searchParams.set("order", "asc");
    if (input.includeRelationships !== false) {
      url.searchParams.set("include", HOLODEX_VIDEO_INCLUDE_FIELDS.join(","));
    }

    const response = await this.request(url.toString(), {
      headers: this.headers({ Referer: "https://holodex.net/", Origin: "https://holodex.net" })
    });

    if (!response.ok) {
      throw new Error(`Holodex videos request failed with HTTP ${response.status}: ${await response.text()}`);
    }

    const body = (await response.json()) as { items?: HolodexSearchItem[]; total?: number } | null;
    if (!body || !Array.isArray(body.items) || !Number.isSafeInteger(body.total) || Number(body.total) < 0) {
      throw new HolodexCatalogCoverageError("Holodex videos page is missing valid items or its total");
    }
    return { items: body.items, total: Number(body.total) };
  }

  async fetchVideoDetail(videoId: string, input: { includeRelationships?: boolean } = {}): Promise<HolodexVideoDetail> {
    const url = new URL(`${HOLODEX_DETAIL_API_URL}/${encodeURIComponent(videoId)}`);
    if (input.includeRelationships !== false) {
      url.searchParams.set("include", HOLODEX_VIDEO_INCLUDE_FIELDS.join(","));
    }

    const response = await this.request(url.toString(), {
      headers: this.headers({
        Referer: "https://holodex.net/",
        Origin: "https://holodex.net"
      })
    });

    if (!response.ok) {
      throw new Error(`Holodex detail request for ${videoId} failed with HTTP ${response.status}: ${await response.text()}`);
    }

    return normalizeVideoDetailBody(videoId, await response.json(), input.includeRelationships !== false);
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const cached = await this.responseCache?.read(url, init);
    if (cached) { return cached; }
    const maxRetries = this.rateLimit?.maxRetries ?? 4;
    let attempt = 0;
    let transientAttempts = 0;

    for (;;) {
      await this.waitForRateLimitTurn();
      this.requestCount += 1;
      let response: Response;
      try {
        response = await this.fetchWithTimeout(url, init);
      } catch (error) {
        if (transientAttempts >= 2) throw error;
        this.retryCount += 1;
        await this.sleep(500 * 2 ** transientAttempts++);
        continue;
      }
      this.observeServerQuota(response);
      if (response.status >= 500) {
        const delay = response.headers.has("retry-after")
          ? this.getRetryDelayMs(response, transientAttempts + 1) : 500 * 2 ** transientAttempts;
        // Pause every worker before releasing the response. A server outage is
        // independent of the API quota and must not inflate the quota wait metric.
        const now = Date.now();
        const alreadyWaiting = now < this.serverRetryUntil;
        this.serverRetryUntil = Math.max(this.serverRetryUntil, now + delay);
        await response.body?.cancel();
        if (transientAttempts >= 2) {
          const reason = response.status === 522 ? "Cloudflare could not connect to Holodex" : "Holodex is unavailable";
          throw new Error(`${reason} (HTTP ${response.status}). Retry in ${Math.ceil(delay / 1000)}s or later.`);
        }
        this.retryCount += 1;
        transientAttempts += 1;
        if (!alreadyWaiting) this.rateLimit?.onServerRetry?.(response.status, delay);
        continue;
      }
      if (response.status !== 429 || attempt >= maxRetries) {
        if (response.ok && this.responseCache) {
          await this.responseCache.write(url, init, response.clone());
        }
        return response;
      }

      attempt += 1;
      this.retryCount += 1;
      // All workers share the server's cooldown, including newly queued work.
      this.retryAfterUntil = Math.max(this.retryAfterUntil, Date.now() + this.getRetryDelayMs(response, attempt));
      await response.body?.cancel();
    }
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const timeoutMs = Math.max(5_000, Math.round(this.rateLimit?.requestTimeoutMs ?? 45_000));
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await this.fetcher(url, {
        ...init,
        signal: controller.signal
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`Holodex request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async waitForRateLimitTurn(): Promise<void> {
    const maxRequests = Math.max(1, Math.floor(this.rateLimit?.maxRequests ?? 1));
    const windowMs = Math.max(1000, Math.floor(this.rateLimit?.windowMs ?? 1000));

    for (;;) {
      const now = Date.now();
      if (now < this.serverRetryUntil) {
        await this.sleep(this.serverRetryUntil - now);
        continue;
      }
      if (now < this.retryAfterUntil) {
        this.announceWait(this.retryAfterUntil - now);
        await this.waitForQuota(this.retryAfterUntil - now);
        continue;
      }
      if (!this.rateLimit) {
        return;
      }
      this.requestTimestamps = this.requestTimestamps.filter((timestamp) => now - timestamp < windowMs);
      if (this.requestTimestamps.length < maxRequests) {
        this.requestTimestamps.push(now);
        return;
      }

      const waitMs = windowMs - (now - this.requestTimestamps[0]) + 250;
      this.announceWait(Math.max(250, waitMs));
      await this.waitForQuota(Math.max(250, waitMs));
    }
  }

  private observeServerQuota(response: Response): void {
    const numberHeader = (name: string) => {
      const raw = response.headers.get(name);
      return raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
    };
    const limit = numberHeader("x-ratelimit-limit");
    const remaining = numberHeader("x-ratelimit-remaining");
    const resetAt = numberHeader("x-ratelimit-reset") * 1000;
    const serverNow = Date.parse(response.headers.get("date") ?? "");
    const waitMs = resetAt - serverNow;
    // Headers may only make our existing rolling limit stricter. Keep four
    // requests of headroom for workers already in flight and other local use.
    if (Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(remaining) &&
        remaining >= 0 && remaining <= Math.min(4, limit) && Number.isFinite(serverNow) &&
        waitMs >= 0 && waitMs <= (this.rateLimit?.windowMs ?? 120_000) + 5_000) {
      this.retryAfterUntil = Math.max(this.retryAfterUntil, Date.now() + waitMs + 1000);
    }
  }

  private async waitForQuota(ms: number): Promise<void> {
    if (this.quotaWaiters++ === 0) this.quotaWaitStartedAt = Date.now();
    try {
      await this.sleep(ms);
    } finally {
      if (--this.quotaWaiters === 0) this.quotaWaitMs += Date.now() - this.quotaWaitStartedAt;
    }
  }

  private announceWait(waitMs: number): void {
    if (Date.now() >= this.announcedWaitUntil) {
      this.announcedWaitUntil = Date.now() + waitMs;
      this.rateLimit?.onRateLimitWait?.(waitMs);
    }
  }

  private getRetryDelayMs(response: Response, attempt: number): number {
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter) {
      const seconds = Number.parseFloat(retryAfter);
      if (Number.isFinite(seconds)) {
        return Math.max(1000, seconds * 1000);
      }

      const retryDate = Date.parse(retryAfter);
      if (Number.isFinite(retryDate)) {
        return Math.max(1000, retryDate - Date.now());
      }
    }

    return Math.min(120_000, 10_000 * attempt);
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private headers(extraHeaders: Record<string, string>): HeadersInit {
    const headers: Record<string, string> = {
      "User-Agent": HOLODEX_USER_AGENT,
      Accept: "application/json, text/plain, */*",
      ...extraHeaders
    };

    if (this.apiKey?.trim()) {
      headers["X-APIKEY"] = this.apiKey.trim();
    }

    return headers;
  }
}
