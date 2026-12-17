import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { CATALOG_CHECK_INTERVAL_MS, CATALOG_MANIFEST_ASSET, CATALOG_REPOSITORY, appVersionAtLeast, parseCatalogUpdateManifest } from "../../src/shared/catalogUpdate";
import { catalogHash, validateCatalogDatabase } from "./catalogUpdatePackage";
import { CATALOG_IMPORTS_VERSION, mergeBundledOfficialData } from "./officialDataMergeService";
import type { DatabaseService } from "./database";
import type { AppPathSet } from "./appPaths";

interface CatalogUpdateOptions {
  database: DatabaseService;
  paths: AppPathSet;
  appVersion: string;
  fetcher?: typeof fetch;
  merge?: typeof mergeBundledOfficialData;
  log?: (message: string) => void;
  onApplied?: (version: string) => void;
  canApply?: () => boolean;
}

async function readBounded(response: Response, maximum: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > maximum) throw new Error("Catalog download is too large");
  if (!response.body) throw new Error("Empty catalog response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) throw new Error("Catalog download is too large");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, CATALOG_CHECK_INTERVAL_MS];

export class CatalogUpdateService {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: "idle" | "running" | "stopped" = "idle";
  private nextCheckAt = 0;
  private failures = 0;
  private readonly checkedFile: string;
  private pending: Promise<string> | null = null;
  private applying: Promise<unknown> | null = null;
  private localRefreshes = 0;

  constructor(private readonly options: CatalogUpdateOptions) {
    this.checkedFile = path.join(options.paths.dataDirectory, "catalog-updates", "last-check.json");
    try {
      const last = JSON.parse(fs.readFileSync(this.checkedFile, "utf8"));
      // Older clients recorded attempts before fetching. Only reuse a confirmed check of this library.
      if (last.appVersion === options.appVersion && last.version === options.database.getSettings()["hololive.officialDataVersion"] &&
          Number.isSafeInteger(last.checkedAt) && last.checkedAt <= Date.now()) {
        this.nextCheckAt = last.checkedAt + CATALOG_CHECK_INTERVAL_MS;
      }
    } catch { /* First run or interrupted cache write. */ }
  }

  start(): void {
    if (this.state === "running") return;
    this.state = "running";
    this.wake();
  }

  // Re-evaluate the wall clock after sleep, when a timer may still have time remaining.
  wake(): void {
    if (!this.pending) this.schedule(2_000);
  }

  private schedule(delay: number): void {
    if (this.state !== "running") return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.checkForUpdates(); }, delay);
    this.timer.unref();
  }

  stop(): void {
    this.state = "stopped";
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async withLocalRefresh<T>(work: () => Promise<T>): Promise<T> {
    this.localRefreshes++;
    try { await this.applying; return await work(); } finally { this.localRefreshes--; }
  }

  checkForUpdates(force = false): Promise<string> {
    this.pending ??= this.check(force).catch(error => {
      this.options.log?.(`[catalog-update] deferred: ${error instanceof Error ? error.message : String(error)}`);
      return "failed";
    }).then(status => {
      this.scheduleNext(status);
      return status;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  private scheduleNext(status: string): void {
    if (this.state === "stopped" || status === "disabled") return;
    const now = Date.now();
    if (status === "current" || status === "merged" || status === "requires-app-update") {
      this.failures = 0;
      this.nextCheckAt = now + CATALOG_CHECK_INTERVAL_MS;
      const {database, appVersion, log} = this.options;
      try {
        const version = database.getSettings()["hololive.officialDataVersion"];
        if (status !== "merged") log?.(`[catalog-update] ${status} local=${version ?? "none"}`);
        fs.writeFileSync(this.checkedFile, JSON.stringify({checkedAt: now, appVersion, version, status}));
      } catch { log?.("[catalog-update] could not save last check"); }
    } else if (status === "busy") {
      this.schedule(15_000);
      return;
    } else if (status !== "recently-checked") {
      // A failed or interrupted update must never suppress the next startup check.
      const delay = RETRY_DELAYS_MS[Math.min(this.failures++, RETRY_DELAYS_MS.length - 1)];
      this.nextCheckAt = now + delay;
      this.options.log?.(`[catalog-update] ${status}, retry in ${delay / 1000}s`);
    }
    this.schedule(Math.max(0, this.nextCheckAt - now));
  }

  private disabled(): boolean {
    return this.state === "stopped" || this.options.database.getSettings()["hololive.catalogAutoUpdates"] === "false";
  }

  private async check(force: boolean): Promise<string> {
    const {database, paths} = this.options;
    if (this.disabled()) return "disabled";
    const remaining = this.nextCheckAt - Date.now();
    if (!force && remaining > 0 && remaining <= CATALOG_CHECK_INTERVAL_MS) return "recently-checked";
    if (this.localRefreshes || this.options.canApply?.() === false) return "busy";
    const cache = path.dirname(this.checkedFile);
    const fetcher = this.options.fetcher ?? globalThis.fetch.bind(globalThis);
    const get = (url: string) => fetcher(url, {signal: AbortSignal.timeout(90_000), cache: "no-store"});
    fs.mkdirSync(cache, {recursive: true});
    const response = await get(`https://github.com/${CATALOG_REPOSITORY}/releases/latest/download/${CATALOG_MANIFEST_ASSET}`);
    if (response.status === 404) return "not-published";
    if (!response.ok) throw new Error(`Catalog manifest HTTP ${response.status}`);
    const manifest = parseCatalogUpdateManifest(JSON.parse((await readBounded(response, 16_384)).toString()));
    if (this.disabled()) return "disabled";
    if (!appVersionAtLeast(this.options.appVersion, manifest.minAppVersion)) return "requires-app-update";
    const settings = database.getSettings();
    const localVersion = settings["hololive.officialDataVersion"] ?? "";
    // An upgraded client may already have a newer silent catalog than the app
    // bundle. Fetch that exact catalog once to recover its skipped import data.
    if (localVersion > manifest.version ||
        (localVersion === manifest.version && settings[CATALOG_IMPORTS_VERSION] !== "pending")) return "current";
    const payload = await get(manifest.database.url);
    if (!payload.ok) throw new Error(`Catalog database HTTP ${payload.status}`);
    const compressed = await readBounded(payload, manifest.database.bytes);
    if (compressed.length !== manifest.database.bytes || catalogHash(compressed) !== manifest.database.sha256) throw new Error("Catalog download checksum does not match");
    const bytes = gunzipSync(compressed, {maxOutputLength: manifest.database.uncompressedBytes});
    await validateCatalogDatabase(bytes, manifest);
    // Local API refreshes take precedence. Check again after all async work.
    if (this.disabled()) return "disabled";
    if (this.localRefreshes || this.options.canApply?.() === false) return "busy";
    const stage = fs.mkdtempSync(path.join(cache, "stage-"));
    try {
      fs.writeFileSync(path.join(stage, "holoshelf-template.sqlite"), bytes);
      fs.writeFileSync(path.join(stage, "official-data.json"), JSON.stringify({schema: 1, version: manifest.version, generatedAt: manifest.generatedAt}));
      const merging = (this.options.merge ?? mergeBundledOfficialData)({database, paths: {...paths, seedDirectory: stage}, isPackaged: true, log: this.options.log});
      this.applying = merging;
      const result = await merging;
      if (result.status === "merged") {
        this.options.log?.(`[catalog-update] applied ${manifest.version}`);
        this.options.onApplied?.(manifest.version);
      }
      return result.reason === "current-version" ? "current" : result.status;
    } finally {
      this.applying = null;
      // Only the freshly created child of our cache directory is removed.
      fs.rmSync(stage, {recursive: true, force: true});
    }
  }
}
