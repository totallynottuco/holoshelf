# Holoshelf

Holoshelf is a Windows desktop app for keeping a local Hololive music, talent, tier-list, playlist, and bracket shelf. It is an unofficial fan project and stores your data locally in SQLite.

## Features

- Drag-and-drop Hololive tier list maker with multiple boards and customization.
- Hololive music catalog built from Holodex data, including originals, covers, collabs, and duplicate cleanup.
- YouTube playlist-style player, queue, favorites, markers, ratings, and exclusions.
- Import public or unlisted YouTube playlists and individual video links from **Player → Playlists → Import** without an API key. Review suggestions, choose which custom songs to keep, then add to new or existing playlists, Favorites, or both. Reimporting a playlist skips songs already in the destination. The result window offers Undo for up to ten minutes.
- Custom talent support for personal local additions.
- Single- and double-elimination song brackets with saved runs, exports, and format-filtered historical stats.
- Optional Holodex and YouTube API keys that are locally stored for manual updating.
- GitHub Releases auto-update support for packaged Windows builds.

Bracket history filters use overall finishing placements across completed single- and double-elimination tournaments. Top X includes complete tied groups; qualifying songs combine across history with existing song-identity deduplication, independently of the new bracket's size. App version 1.1.96 automatically repairs legacy archive ranks and Top 4/8/16 flags once on startup, including archives without their original brackets. The transactional repair preserves outcomes, champions, saved snapshots, and personal data, and cached engine standings normalize before reuse. This repair requires the app update; a silent song/stat catalog update cannot replace bracket logic.

Music duplicate matching recognizes channel-prefixed titles such as `Artist / Song` and `Artist | Song` while Holodex song metadata is still missing. Song translations still use their song segment, and performer and duration checks remain required. Version 1.1.96 also rechecks existing libraries once and preserves personal notes, ratings, Favorites, playlists, and queue references when retiring topic-audio duplicates.

## Updating bundled release data

Double-click `Update Release Data.cmd` to refresh the maintainer database and regenerate the sanitized data shipped with the installer. The source database is `data/holoshelf.sqlite`; an installed app keeps personal data separately in AppData.

The batch runner and `npm run release:data:refresh` automatically load maintainer keys from `secrets/api-keys.txt`. Each line uses `HOLODEX your-key` or `YOUTUBE your-key`; `NAME=value` and `NAME: value` also work. To keep the existing file outside the repository, create an ignored `.release-secrets.json` containing `{"directory":"C:/path/to/secrets"}`, or set `HOLOSHELF_RELEASE_SECRETS_DIR`. Explicit API key arguments and environment variables take priority. The wizard only asks for keys that are missing. Key values are passed in memory, never printed or added to the installer; the secrets folder and local path configuration are ignored by Git. Run `npm run release:data:wizard -- --check-credentials` to check configuration without refreshing data or revealing values.

Catalog refreshes verify every candidate and existing representative against YouTube before duplicate selection. Artifact imports and the separate Custom Import form require a YouTube key. Player playlist imports use the bundled reader to verify new custom songs. Public and unlisted processed videos are admitted. Public live streams or premieres also need explicit broadcast metadata. Private, missing, processing, unverified, or worldwide-blocked videos are deferred and reconsidered on later refreshes. Ordinary country-limited releases remain eligible. Automatic availability failures preserve personal ratings, playlists, and queue references and do not become permanent user exclusions. Fresh checks are reused for the statistics phase to avoid duplicate API calls. Matching official audio is consolidated into the same artist's official MV, while distinct performances and versions remain separate.

The worldwide catalog carries YouTube's country restrictions. Holoshelf filters completed recordings using the system country or the two-letter `sources.youtubeRegionCode` override. Verified premieres and live previews remain visible. Saved playlist entries, ratings, and exclusions are preserved.

Holoshelf checks a blocked new release at local midnight on its release date, or when the app next opens or resumes. Unconfirmed releases retry after 15 minutes, then an hour, four hours, twelve hours and a day. Older restrictions normally follow fresh catalog data. If that evidence goes a week without a refresh, Holoshelf checks independently. Retry times are saved per country across restarts. Only confirmed availability lifts a hold. The checks use public YouTube page metadata when no API key is configured.

Verified catalog exports also clear older duplicate decisions for every retained official video. This lets released clients recover distinct recordings restored by newer catalog rules while preserving personal exclusions and saved references.

The release runner chooses one playable presentation of a song from the credited artist and cast. It uses structured song metadata, quoted titles, and explicit artist–song credits on music-show uploads. It prefers an official MV, then a full artist release; when only equivalent live videos exist it keeps a stable representative. Compatible durations are required. Conflicting credits, separate arrangements, multi-song uploads, and ambiguous titles are left alone. Silent updates carry direct replacements for older uploads so Favorites, playlists, and personal song records can follow the surviving video. The runner and silent publisher check the finished catalog for unresolved matches before release.

TV-size and creditless anime opening/ending edits use the credited song identity, including explicit matching theme credits in descriptions when the title names only the show. Cleanup prefers a longer full version by the same performers, including uploads on other official channels, and handles exact video-title aliases when structured song metadata differs. It keeps edits without a suitable full counterpart, separate performers, and multi-song recordings. Replacement preserves Favorites, playlists, queue entries, notes, and ratings; exclusions remain attached to the exact excluded video. Existing libraries receive the repair once on app upgrade, and the release-data runner and silent catalog merge use the same rules.

Catalogs produced with these broadcast-edit repairs require app version 1.1.95 or newer. Publish that compatible app release first: 1.1.94 can transfer an excluded edit's exclusion onto its full MV and discard edit-specific notes. The publisher checks this minimum before uploading data.

For an existing installation, the wizard defaults to a fast **data-only update**: it applies the new bundled catalog directly and verifies the AppData merge. The app version stays the same. A full app rebuild/install with a patch-version bump remains available for app-code changes, along with a seed-only option.

Wizard option **4: Update local data and publish a silent songs/stats update to GitHub** refreshes the complete Holodex catalog and YouTube stats, validates the sanitized seed, applies and verifies a local data-only update when Holoshelf is installed, then uploads a compressed database and `holoshelf-catalog.json` to the existing latest stable GitHub release. It does not create a release or tag, change release notes, upload an installer, bump the app version, or push source commits. It requires GitHub CLI authentication with release-upload access. Existing immutable releases cannot accept asset updates. The wizard checks publishing prerequisites before spending API quota. Option 1 continues to apply a local data-only update without publishing.

**Current catalogs require Holoshelf 1.1.97 or later.** Settings includes **Automatically keep songs and stats up to date**, enabled by default. Holoshelf checks the latest catalog shortly after startup and every 30 minutes while open. After sleep it checks if an update is due. Failed requests retry after 1, 5, 15, then 30 minutes. Each catalog is complete, so clients can skip intermediate releases. Updates require no API keys, popup, or restart.

Starting with 1.2.5, a personal import with the same YouTube ID as an official video receives catalog stats and release dates while retaining its personal title and credits. Holoshelf links alternate uploads only when the catalog identifies a replacement and the performers, version, and recording details agree. Playlists and Favorites use the preferred upload. The original import stays on the device as a fallback. These links are private and never included in the public catalog.

Normal app releases also publish a catalog. GitHub counts downloads separately for each asset. Option 4 replaces the manifest on every publication, and clients with current data only fetch the manifest. To verify a particular installation, check its local `app.log` for `[catalog-update]` entries or `catalog-updates/last-check.json` for the last completed check. Holoshelf sends no installation receipts.

Clients validate the repository download URL, app compatibility, compressed and SQLite checksums, bounded sizes, database integrity, version, absence of personal records/secrets, and complete fresh statistics before merging. The existing transactional merge preserves personal playlists, markers, exclusions, custom songs/talents, tiers, brackets, and newer personal stats. A failed download or validation leaves the current catalog usable. User-requested API refreshes take precedence. Visible libraries refresh quietly without reloading the window or interrupting playback. Only songs, stats, and catalog metadata travel through this channel; image files continue through the existing image cache.

To inspect the assets without publishing, or publish an already fully refreshed seed:

```powershell
npm run release:data:publish -- --prepare-only
npm run release:data:publish -- --yes
```

The publisher verifies the payload asset before replacing the small manifest and retains older payloads so cached manifests remain usable. It refuses older snapshots, inconsistent same-version contents, or a release that changed during publication. GitHub may briefly return 404 while a manifest is replaced; clients keep their current data and check again later.

The data-only updater stages the complete seed, reuses unchanged files through hard links (or copies when unsupported), and swaps the installed seed directory. It retains the old seed and a personal database snapshot until verification succeeds. A verification failure closes the app and restores both snapshots. Unsupported manifests and older seeds are rejected before installation. If restoration itself fails, recovery files are retained and their location is reported.

Holodex pages, collaboration channels, and missing video details now use up to four simultaneous requests. Channel metadata and music fetching share the existing quota of 76 requests per 120 seconds. Low remaining quota reported by the server pauses new requests until its reset, retaining four requests of headroom; a `Retry-After` response also pauses all workers. Server headers can only tighten the local quota. The full historical scan, cleanup rules, backups, and seed sanitization remain enabled. Collaboration responses already include video details, so those details are reused instead of requested again ([Holodex API documentation](https://docs.holodex.net/)).

Official music now requests up to 5,000 videos per page, and channel metadata requests up to 500 channels, with the same descriptions, songs, and mentions. Live checks confirmed that the current API accepts these larger pages, although its older documentation lists a smaller limit. Video pagination follows the actual returned page size, falls back to 50 if the API rejects the larger limit, and verifies unique IDs against each topic's reported total before replacing the catalog. Missing pages, changing totals, duplicate IDs, and malformed responses fail the refresh and discard inconsistent resume pages. `holodexCoverage` records the checked totals in the release summary. Channel pagination counts raw records before filtering excluded channels, adapts to the documented 50-channel cap or rejected larger requests, and rejects repeated or malformed records. Existing HOLOSTARS exclusions also cover the English group channel. Transport failures and server errors retry twice within the same quota.

A fresh live scan with the larger pages took **25.4 seconds for fetching and cleanup including channels**, compared with **148 seconds** using 500-video and 50-channel pages. Requests fell from **90 to 76**, and quota waiting fell from about **69 seconds to zero**, with zero retries. It fetched all **6,565** reported uploads, all **138** raw channel records, and the same **73** collaboration-channel queries. Replaying identical captured responses through both implementations produced exactly matching cleaned rows, metadata, and duplicate decisions. Database import is separate and takes about seven seconds. The shared quota remained unchanged. Timings depend on upstream latency; retries, additional channels, or catalog growth can still require legitimate waits.

YouTube statistics also use four simultaneous 50-video batches, with one database write per group. Failed HTTP requests and malformed responses do not remove videos. The console reports stage timings and quota waits; `data/holodex-refresh/latest/summary.json` records `timingsMs` and `holodexRequestMetrics` (requests, retries, and elapsed `quotaWaitMs`, counting simultaneous waiters once). The wizard also reports elapsed time for build and install commands.

Statistics cover every active official catalog video, including group songs without an individual talent assignment. Duplicate cleanup runs before the API requests and again after fresh counts arrive, because representative selection can depend on view counts. Progress reports batches and updated counts; transient network/429/5xx failures are retried twice, while invalid counts and duplicate or unexpected response IDs fail the batch. A full stats refresh refuses to generate a seed until saved counts cover the remaining catalog with fresh timestamps. The summary records `statsCoverage` and `statsRefreshComplete`; explicitly skipped or limited refreshes remain visible. Installation verifies the actual YouTube counts and timestamps in both the installed seed and AppData, allowing newer personal refreshes and personal exclusions.

When using `--db`, `--images`, or `--artifacts`, seed generation uses those resolved source paths too. An explicit missing database fails instead of silently reusing an older seed.

Database startup maintenance saves one complete snapshot after migrations, channel updates and cleanup finish. Normal edits save immediately. A failed startup leaves the original disk snapshot unchanged.

Version 1.2.4 runs a one-time cleanup of legacy rows left by deleted brackets and removed catalog items. If it finds rows to remove, it saves and verifies a compressed copy in `backups/holoshelf-legacy-*.json.gz` before committing the cleanup. The file stays on your computer and includes the original table columns and values, including any old match picks. If the copy cannot be saved, cleanup rolls back and retries on the next launch. Edited tracking records and entries still used by saved matches stay in the database.

Interrupted Holodex refreshes can resume from completed API responses under `data/release-request-cache`. Saved responses bypass network requests and quota waits; API credentials are hashed for cache identity and are not stored in the cache. Sessions expire after one hour and are invalidated when a refresh completes. Changing the database version, query options, or API credentials prevents inappropriate reuse. A resumed dataset keeps the original fetch session's timestamp. Every completed run starts fresh next time. To discard an unfinished session explicitly:

```powershell
npm run release:data:refresh -- --fresh
```

Concurrency can be adjusted independently (1–8) when running the refresh directly. For serial requests:

```powershell
npm run release:data:refresh -- --concurrency=1 --stats-concurrency=1
```

Run the offline benchmark without API keys or network access:

```powershell
npm run build:electron
node scripts/benchmark-release-data.mjs
node scripts/benchmark-release-data.mjs --page-size=50
node scripts/benchmark-release-data.mjs --concurrency=1
node scripts/benchmark-release-data.mjs --resume
node scripts/benchmark-data-only-update.mjs
```

The benchmark uses simulated API latency and a disposable copy of the bundled seed under `data/benchmarks`. It never reads the maintainer database. Before the larger-page changes, a local comparison with 20 ms simulated latency produced:

| Measurement | Previous implementation | Initial parallel implementation |
| --- | ---: | ---: |
| Holodex fetching and cleanup | 4,789 ms | 808 ms |
| Holodex requests | 158 | 99 |
| YouTube statistics for 2,943 videos | 2,692 ms | 726 ms |
| Full SQLite rewrites during statistics | 59 | 15 |
| SQLite bytes written during statistics | 952 MiB | 242 MiB |

The cleaned Holodex output hashes matched. These measurements isolate fetching, cleanup, and statistics; they exclude installer packaging. Live timings depend on API latency and quota waits, so the benchmark speedup does not predict the complete release workflow's duration.

A second local experiment measured the full installer build at **50.3 seconds**, before installer execution or app startup. Applying a changed database and reports directly to a disposable installation took **0.42 seconds** for staging, or **5.91 seconds including the real SQLite merge**. It copied seven changed files (25 MiB), reused 297 unchanged files, and verified personal marker values. This integration benchmark excludes launching the installed Electron app.

Before the larger-page changes, a simulated interruption after 60 successful Holodex responses resumed with **39 live requests instead of repeating all 99**, with the same cleaned-output hash. Resume only accelerates unfinished runs; fresh full scans remain subject to upstream latency and the configured quota.


Bracket date filters accept a single year (`2022`) or an inclusive year range (`2020-2022`), alongside exact From/To dates. New brackets default to **song release date**; **video upload date** remains selectable. Existing brackets keep their original filters and entries. The Match Lobby shows a live entrant lineup for Top Songs and Random Songs. Named personal presets save and load the complete configuration from a compact scrollable card strip; all existing filters remain available under More filters. Presets persist in the personal database and stay out of published catalogs. Random draws remain stable until Redraw, and creation checks the reviewed lineup before saving. Previewing and cancelling never save a bracket.

Release dates come from conservatively matched official Hololive release pages or explicit distributor “Released on” credits for that recording. Covers and distinct versions never inherit the original singer’s release date. When an explicit release date is unavailable, the retained music or cover video’s own upload date is its release date. Date evidence survives topic/audio replacement, and a later album reissue does not overwrite an earlier known release.

Update Release Data collects these dates automatically and includes them with songs and statistics in sanitized installer seeds and silent catalogs. Public metadata is cached: normal runs check the index for new releases and reuse matched detail pages, with a weekly full index refresh. Provider failures retain existing evidence. Date-aware catalogs require app **1.1.97** or newer to preserve exact-video exclusions during replacement; publish the compatible app release before advancing the silent catalog. Personal data and saved brackets are never part of the published payload.
