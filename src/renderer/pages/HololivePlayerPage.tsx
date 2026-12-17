import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Download, FileMusic, ImageDown, ListMusic, ListPlus,
  Maximize2, PanelLeftOpen, Pencil, Play, Plus, Save, Search, Shuffle, SlidersHorizontal, Trash2, X, ListVideo
} from "lucide-react";
import type {
  HololiveIdol,
  HololiveMusicLibraryResponse,
  HololiveMusicMarker,
  HololiveMusicPlaylist,
  HololiveMusicResolvedItem,
  HololiveMusicRow,
  HololiveMusicTopic
} from "../../shared/contracts";
import type { HololiveMusicLibraryCollabScope, HololiveMusicLibrarySort } from "../../shared/ipc";
import { getHololiveCanonicalTalentIdentity, getHololiveCanonicalTalentId } from "../../shared/hololiveTalentIdentity";
import { api } from "../api";
import { CompactSelect } from "../components/CompactSelect";
import { useHololiveActionToast } from "../components/HololiveActionToast";
import { musicMarkerLabel } from "../components/HololiveMusicMarker";
import { hololiveMusicRowTitle as songTitle, hololiveResolvedItemMeta as itemMeta, hololiveResolvedItemTitle } from "../components/HololiveMusicText";
import { HololivePlaylistMenu } from "../components/HololivePlaylistMenu";
import { HololiveViewSwitch } from "../components/HololiveViewSwitch";
import { useDismissableLayer } from "../lib/useDismissableLayer";
import { useHololivePlayer } from "../player/HololivePlayerContext";
import { PlayerTransport, type PlayerLayout } from "../player/PlayerTransport";
import { PlayerSplit } from "../player/PlayerSplit";
import { PlaylistImport } from "../player/PlaylistImport";
import { Cover, PlaylistArt, PlayerPopover, SongItemList, SongLabel, TrackButtons, thumbnail } from "../player/PlayerSongs";
import "./HololivePlayerPage.css";

const LIBRARY_PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
const LIBRARY_SORT_OPTIONS: Array<{ value: HololiveMusicLibrarySort; label: string }> = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "views_desc", label: "Most views" },
  { value: "views_asc", label: "Least views" }
];
const LIBRARY_SCOPE_OPTIONS: Array<{ value: HololiveMusicLibraryCollabScope; label: string }> = [
  { value: "all", label: "All songs" },
  { value: "solo", label: "Solo" }
];
const PLAYER_LIBRARY_TOPIC_SETTING_KEY = "hololive.player.libraryTopicId";
const PLAYER_LIBRARY_SORT_SETTING_KEY = "hololive.player.librarySort";
const PLAYER_LIBRARY_PAGE_SIZE_SETTING_KEY = "hololive.player.libraryPageSize";
const PLAYER_LIBRARY_TALENT_SETTING_KEY = "hololive.player.libraryTalentId";
const PLAYER_LIBRARY_SCOPE_SETTING_KEY = "hololive.player.libraryCollabScope";
const PLAYER_SELECTED_PLAYLIST_SETTING_KEY = "hololive.player.selectedPlaylistId";

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function itemTitle(item: HololiveMusicResolvedItem): string {
  return hololiveResolvedItemTitle(item, "Unavailable song");
}

export function HololivePlayerPage() {
  const {
    data,
    queue,
    state,
    currentItem,
    currentVideoId,
    activePlaylist,
    nextItem,
    playing,
    loadPlayerData,
    applyPlayerData,
    playQueueItem,
    loadQueueItem,
    playPlaylistItem,
    shufflePlaylist,
    playVideoNow,
    queueVideo,
    playVisibleVideos,
    togglePlayPause
  } = useHololivePlayer();
  const { showToast, showUndoToast } = useHololiveActionToast();
  const [library, setLibrary] = useState<HololiveMusicLibraryResponse | null>(null);
  const [talents, setTalents] = useState<HololiveIdol[]>([]);
  const [query, setQuery] = useState("");
  const [topicId, setTopicId] = useState<HololiveMusicTopic | "all">("all");
  const [librarySort, setLibrarySort] = useState<HololiveMusicLibrarySort>("newest");
  const [libraryTalentId, setLibraryTalentId] = useState<string>("all");
  const [libraryCollabScope, setLibraryCollabScope] = useState<HololiveMusicLibraryCollabScope>("all");
  const [talentFilterOpen, setTalentFilterOpen] = useState(false);
  const [talentFilterQuery, setTalentFilterQuery] = useState("");
  const [libraryPage, setLibraryPage] = useState(0);
  const [libraryPageSize, setLibraryPageSize] = useState<number>(50);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [expandedPlaylistId, setExpandedPlaylistId] = useState<string | null>(null);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [importing, setImporting] = useState(false);
  const [playlistNameDraft, setPlaylistNameDraft] = useState("");
  const [renamingPlaylistId, setRenamingPlaylistId] = useState<string | null>(null);
  const [playlistRenameDraft, setPlaylistRenameDraft] = useState("");
  const [savingQueue, setSavingQueue] = useState(false);
  const [queueNameDraft, setQueueNameDraft] = useState("New playlist");
  const [bulkPlaylistOpen, setBulkPlaylistOpen] = useState(false);
  const [bulkActionPending, setBulkActionPending] = useState<"play" | "queue" | "playlist" | null>(null);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [libraryRefreshVersion, setLibraryRefreshVersion] = useState(0);
  const libraryRequestIdRef = useRef(0);
  const lastPreferences = useRef(new Map<string, string>());
  const talentFilterRef = useRef<HTMLDivElement | null>(null);
  const bulkActionsRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<PlayerLayout>("split");
  const [tab, setTab] = useState<"Library" | "Playlists" | "Queue">("Library");
  const [filters, setFilters] = useState(false);
  const [downloads, setDownloads] = useState(false);
  const [loading, setLoading] = useState(true);
  const searchRef = useRef<HTMLInputElement>(null);
  const libraryList = useRef<HTMLDivElement>(null);
  const playlistPanel = useRef<HTMLElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ enabled: filters, ref: filterRef, onDismiss: () => setFilters(false) });

  useLayoutEffect(() => {
    window.dispatchEvent(new Event("hololive-player-layout"));
  }, [layout, currentVideoId]);

  // Follow only the open playback source. Browsing during a song shouldn't
  // snap back on pause, marker changes or a refreshed copy of the playlist.
  const followedItemId = expandedPlaylistId === activePlaylist?.id ? state?.currentPlaylistItemId : null;
  useLayoutEffect(() => {
    if (!followedItemId || tab !== "Playlists" || layout === "watch") return;
    const list = playlistPanel.current?.querySelector(".hololive-player-song-list");
    const row = list?.querySelector("li.active");
    if (!list || !row || list.scrollHeight <= list.clientHeight || list.querySelector(".dragging")) return;

    const bounds = list.getBoundingClientRect();
    const track = row.getBoundingClientRect();
    const offset = track.top - bounds.top + (track.height - list.clientHeight) / 2;
    const smooth = Math.abs(offset) < list.clientHeight && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollTo({ top: list.scrollTop + offset, behavior: smooth ? "smooth" : "instant" });
  }, [followedItemId, tab, layout]);
  useEffect(() => {
    setDownloads(false);
  }, [currentVideoId, layout]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (importing || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable=true]"))) return;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === "Escape" && !document.querySelector(".hs-floating") && !filters) {
        setLayout("split");
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [filters, importing]);
  useDismissableLayer({
    enabled: talentFilterOpen,
    ref: talentFilterRef,
    onDismiss: () => {
      setTalentFilterOpen(false);
      setTalentFilterQuery("");
    }
  });

  useDismissableLayer({
    enabled: bulkPlaylistOpen,
    ref: bulkActionsRef,
    onDismiss: () => setBulkPlaylistOpen(false)
  });

  useEffect(() => {
    let cancelled = false;

    void loadPlayerData();
    void api
      .invoke("hololive:tier-data", null)
      .then((next) => {
        if (!cancelled) {
          setTalents(next.idols);
        }
      })
      .catch((error: unknown) => {
        console.error(error);
      });
    void api
      .invoke("settings:get", null)
      .then((settings) => {
        if (cancelled) {
          return;
        }
        const topic = settings[PLAYER_LIBRARY_TOPIC_SETTING_KEY];
        if (topic === "Original_Song" || topic === "Music_Cover" || topic === "all") {
          setTopicId(topic);
        }
        const sort = settings[PLAYER_LIBRARY_SORT_SETTING_KEY];
        if (sort === "newest" || sort === "oldest" || sort === "views_desc" || sort === "views_asc") {
          setLibrarySort(sort);
        }
        const pageSize = Number(settings[PLAYER_LIBRARY_PAGE_SIZE_SETTING_KEY]);
        if (LIBRARY_PAGE_SIZE_OPTIONS.includes(pageSize as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number])) {
          setLibraryPageSize(pageSize);
        }
        setLibraryTalentId(settings[PLAYER_LIBRARY_TALENT_SETTING_KEY] ? getHololiveCanonicalTalentId(settings[PLAYER_LIBRARY_TALENT_SETTING_KEY]) : "all");
        const scope = settings[PLAYER_LIBRARY_SCOPE_SETTING_KEY];
        if (scope === "all" || scope === "solo") {
          setLibraryCollabScope(scope);
        }
        setSelectedPlaylistId(settings[PLAYER_SELECTED_PLAYLIST_SETTING_KEY] || null);
      })
      .catch((error: unknown) => {
        console.error(error);
      })
      .finally(() => {
        if (!cancelled) {
          setPreferencesLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  function savePlayerPreference(key: string, value: string) {
    const previous = lastPreferences.current.get(key);
    lastPreferences.current.set(key, value);
    if (previous === undefined || previous === value) return;
    void api.invoke("settings:set", { key, value }).catch((error: unknown) => {
      console.error("Failed to save Player preference", error);
    });
  }

  useEffect(() => {
    if (!preferencesLoaded) {
      return;
    }

    savePlayerPreference(PLAYER_LIBRARY_TOPIC_SETTING_KEY, topicId);
  }, [preferencesLoaded, topicId]);

  useEffect(() => {
    if (!preferencesLoaded) {
      return;
    }

    savePlayerPreference(PLAYER_LIBRARY_SORT_SETTING_KEY, librarySort);
  }, [preferencesLoaded, librarySort]);

  useEffect(() => {
    if (!preferencesLoaded) {
      return;
    }

    savePlayerPreference(PLAYER_LIBRARY_PAGE_SIZE_SETTING_KEY, String(libraryPageSize));
  }, [preferencesLoaded, libraryPageSize]);

  useEffect(() => {
    if (!preferencesLoaded) {
      return;
    }

    savePlayerPreference(PLAYER_LIBRARY_TALENT_SETTING_KEY, libraryTalentId);
  }, [preferencesLoaded, libraryTalentId]);

  useEffect(() => {
    if (!preferencesLoaded) {
      return;
    }

    savePlayerPreference(PLAYER_LIBRARY_SCOPE_SETTING_KEY, libraryCollabScope);
  }, [preferencesLoaded, libraryCollabScope]);

  useEffect(() => {
    if (!preferencesLoaded || !data) {
      return;
    }

    savePlayerPreference(PLAYER_SELECTED_PLAYLIST_SETTING_KEY, selectedPlaylistId ?? "");
  }, [Boolean(data), preferencesLoaded, selectedPlaylistId]);

  useEffect(() => {
    setLoading(true);
    const requestId = libraryRequestIdRef.current + 1;
    libraryRequestIdRef.current = requestId;
    const timer = window.setTimeout(() => {
      void api
        .invoke("hololive:music:library", {
          query,
          topicId: topicId === "all" ? null : topicId,
          sort: librarySort,
          talentId: libraryTalentId === "all" ? null : libraryTalentId,
          collabScope: libraryCollabScope === "all" ? null : libraryCollabScope,
          limit: libraryPageSize,
          offset: libraryPage * libraryPageSize
        })
        .then((next) => {
          if (libraryRequestIdRef.current === requestId) {
            setLibrary(next);
            setLoading(false);
            libraryList.current?.scrollTo(0, 0);
          }
        })
        .catch((error: unknown) => {
          if (libraryRequestIdRef.current === requestId) {
            setLibrary(null);
            setLoading(false);
            showToast({
              message: "Could not load music library",
              detail: error instanceof Error ? error.message : "Try again.",
              tone: "error"
            });
          }
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [libraryCollabScope, libraryPage, libraryPageSize, libraryRefreshVersion, librarySort, libraryTalentId, query, topicId]);

  useEffect(() => {
    if (!library || library.total === 0 || library.offset < library.total) {
      return;
    }
    setLibraryPage(Math.max(Math.ceil(library.total / library.limit) - 1, 0));
  }, [library]);

  useEffect(() => {
    function handleMusicExcluded(event: Event) {
      const detail = (event as CustomEvent<{ youtubeVideoId?: string }>).detail;
      if (!detail?.youtubeVideoId) {
        return;
      }

      setLibrary((current) =>
        current
          ? {
              ...current,
              total: Math.max(current.total - (current.rows.some((row) => row.youtubeVideoId === detail.youtubeVideoId) ? 1 : 0), 0),
              rows: current.rows.filter((row) => row.youtubeVideoId !== detail.youtubeVideoId)
            }
          : current
      );
      refreshLibrary();
    }

    window.addEventListener("hololive-music-excluded", handleMusicExcluded);
    return () => window.removeEventListener("hololive-music-excluded", handleMusicExcluded);
  }, []);

  const selectedPlaylist = data?.playlists.find((playlist) => playlist.id === selectedPlaylistId) ?? data?.playlists[0] ?? null;
  const userPlaylists = useMemo(() => (data?.playlists ?? []).filter((playlist) => !playlist.systemId), [data?.playlists]);
  const talentOptions = useMemo(
    () => {
      const options = [{ value: "all", label: "All talents" }];
      const seen = new Set(options.map((option) => option.value));
      for (const talent of talents
        .slice()
        .sort((left, right) => left.sortOrder - right.sortOrder || left.displayName.localeCompare(right.displayName))) {
        const identity = getHololiveCanonicalTalentIdentity(talent.id, talent.displayName);
        if (!seen.has(identity.id)) {
          seen.add(identity.id);
          options.push({ value: identity.id, label: identity.name });
        }
      }
      return options;
    },
    [talents]
  );
  const selectedTalentLabel = talentOptions.find((option) => option.value === libraryTalentId)?.label ?? "All talents";
  const filteredTalentOptions = useMemo(() => {
    const normalizedQuery = talentFilterQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return talentOptions;
    }
    return talentOptions.filter((option) => option.label.toLowerCase().includes(normalizedQuery));
  }, [talentFilterQuery, talentOptions]);
  const libraryTotal = library?.total ?? 0;
  const libraryPageCount = Math.max(Math.ceil(libraryTotal / libraryPageSize), 1);
  const libraryPageStart = libraryTotal === 0 ? 0 : libraryPage * libraryPageSize + 1;
  const libraryPageEnd = library ? Math.min(library.offset + library.rows.length, library.total) : 0;
  const visibleLibraryRows = library?.rows ?? [];
  const visibleLibraryVideoIds = visibleLibraryRows.map((row) => row.youtubeVideoId);
  const visibleLibraryCount = visibleLibraryRows.length;

  useEffect(() => {
    if (!data) {
      return;
    }

    setExpandedPlaylistId((current) => (current && data.playlists.some((playlist) => playlist.id === current) ? current : null));
    setSelectedPlaylistId((current) => {
      if (current && data.playlists.some((playlist) => playlist.id === current)) {
        return current;
      }
      return data.playlists[0]?.id ?? null;
    });
  }, [data]);

  useEffect(() => {
    if (libraryTalentId === "all" || talents.length === 0) {
      return;
    }
    if (!talentOptions.some((talent) => talent.value === libraryTalentId)) {
      setLibraryTalentId("all");
      setLibraryPage(0);
    }
  }, [libraryTalentId, talentOptions]);

  function togglePlaylist(playlistId: string) {
    setSelectedPlaylistId(playlistId);
    setExpandedPlaylistId((current) => (current === playlistId ? null : playlistId));
  }

  function refreshLibrary() {
    setLibraryRefreshVersion((version) => version + 1);
  }

  useEffect(() => api.onCatalogUpdated(() => {
    refreshLibrary();
    void api.invoke("hololive:tier-data", null).then(next => setTalents(next.idols)).catch(() => undefined);
  }), []);

  function selectLibraryTalent(value: string) {
    setLibraryTalentId(value);
    setLibraryPage(0);
    setTalentFilterOpen(false);
    setTalentFilterQuery("");
  }

  function showPlayerUndoToast(
    response: { undoToken?: string | null; undoLabel?: string | null },
    message: string
  ) {
    if (!response.undoToken) {
      return;
    }

    showUndoToast({
      message,
      undoToken: response.undoToken,
      undoLabel: response.undoLabel,
      onApplied: async () => {
        await loadPlayerData();
        refreshLibrary();
      }
    });
  }

  async function playVisibleLibrarySongs(shuffle = false) {
    if (visibleLibraryVideoIds.length === 0) {
      return;
    }

    setBulkActionPending("play");
    try {
      // Shuffle only this batch. Never scramble the user's saved queue or playlist.
      if (shuffle) {
        for (let i = visibleLibraryVideoIds.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [visibleLibraryVideoIds[i], visibleLibraryVideoIds[j]] = [visibleLibraryVideoIds[j], visibleLibraryVideoIds[i]];
        }
      }
      await playVisibleVideos(visibleLibraryVideoIds);
    } finally {
      setBulkActionPending((current) => (current === "play" ? null : current));
    }
  }

  async function queueVisibleLibrarySongs() {
    if (visibleLibraryVideoIds.length === 0) {
      return;
    }

    setBulkActionPending("queue");
    await applyPlayerData(
      () =>
        api.invoke("hololive:player:queue:bulk-add", {
          youtubeVideoIds: visibleLibraryVideoIds,
          placement: "end"
        }),
      `Queued ${visibleLibraryCount} visible songs`
    );
    setBulkActionPending((current) => (current === "queue" ? null : current));
  }

  async function addVisibleSongsToPlaylist(playlistId: string) {
    if (visibleLibraryVideoIds.length === 0) {
      return;
    }

    const playlist = userPlaylists.find((candidate) => candidate.id === playlistId);
    setBulkActionPending("playlist");
    try {
      await applyPlayerData(
        () =>
          api.invoke("hololive:player:playlist-items:add", {
            playlistId,
            youtubeVideoIds: visibleLibraryVideoIds
          }),
        playlist ? `Added visible songs to ${playlist.name}` : "Playlist updated"
      );
      setBulkPlaylistOpen(false);
    } finally {
      setBulkActionPending((current) => (current === "playlist" ? null : current));
    }
  }

  async function addSongToPlaylist(row: HololiveMusicRow, playlistId: string) {
    const playlist = userPlaylists.find((candidate) => candidate.id === playlistId);
    const alreadyInPlaylist = Boolean(playlist?.items?.some((item) => item.youtubeVideoId === row.youtubeVideoId));

    await applyPlayerData(
      () =>
        api.invoke("hololive:player:playlist-item:add", {
          playlistId,
          youtubeVideoId: row.youtubeVideoId
        }),
      playlist
        ? alreadyInPlaylist
          ? `Removed from ${playlist.name}`
          : `Added to ${playlist.name}`
        : "Playlist updated"
    );
  }

  async function setMarker(item: HololiveMusicRow, marker: HololiveMusicMarker | null) {
    const response = await api.invoke("hololive:music-marker:set", {
      youtubeVideoId: item.youtubeVideoId,
      marker
    });
    window.dispatchEvent(
      new CustomEvent("hololive-music-marker-updated", {
        detail: response
      })
    );
    setLibrary((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((candidate) =>
              candidate.youtubeVideoId === response.youtubeVideoId ||
              (response.markerKey && candidate.markerKey === response.markerKey)
                ? { ...candidate, marker: response.marker }
                : candidate
            )
          }
        : current
    );
    await loadPlayerData();
    showToast({ message: marker ? `${musicMarkerLabel(marker)} saved` : "Marker cleared", tone: "success" });
  }

  async function excludeSong(item: HololiveMusicRow) {
    const response = await api.invoke("hololive:music:exclude", {
      youtubeVideoId: item.youtubeVideoId,
      title: songTitle(item),
      sourceUrl: item.youtubeUrl
    });
    window.dispatchEvent(
      new CustomEvent("hololive-music-excluded", {
        detail: response.data
      })
    );
    await loadPlayerData();
    showPlayerUndoToast(response, "Song excluded");
  }

  function startCreatePlaylist() {
    setPlaylistNameDraft(`Playlist ${(data?.playlists.filter((playlist) => !playlist.systemId).length ?? 0) + 1}`);
    setCreatingPlaylist(true);
  }

  async function createPlaylist(name: string) {
    const playlistName = name.trim();
    if (!playlistName) {
      return;
    }
    try {
      const next = await applyPlayerData(
        () => api.invoke("hololive:player:playlist:create", { name: playlistName }),
        "Playlist created"
      );
      if (!next) {
        return;
      }
      const createdPlaylistId = [...next.playlists]
        .reverse()
        .find((playlist) => !playlist.systemId && playlist.name === playlistName)?.id;
      if (createdPlaylistId) {
        setSelectedPlaylistId(createdPlaylistId);
        setExpandedPlaylistId(createdPlaylistId);
      }
      setPlaylistNameDraft("");
      setCreatingPlaylist(false);
    } catch (error) {
      console.error(error);
      showToast({
        message: "Player action failed",
        detail: error instanceof Error ? error.message : "Try again.",
        tone: "error"
      });
    }
  }

  function startRenamePlaylist(playlistId: string, currentName: string) {
    setRenamingPlaylistId(playlistId);
    setPlaylistRenameDraft(currentName);
  }

  function cancelRenamePlaylist() {
    setRenamingPlaylistId(null);
    setPlaylistRenameDraft("");
  }

  async function renamePlaylist(playlistId: string, name: string) {
    const playlistName = name.trim();
    if (!playlistName) {
      return;
    }
    await applyPlayerData(() => api.invoke("hololive:player:playlist:update", { playlistId, name: playlistName }), "Playlist renamed");
    cancelRenamePlaylist();
  }

  async function performDeletePlaylist(playlistId: string) {
    await applyPlayerData(() => api.invoke("hololive:player:playlist:delete", { playlistId }), "Playlist deleted");
    setSelectedPlaylistId(null);
    setExpandedPlaylistId((current) => (current === playlistId ? null : current));
  }

  function deletePlaylist(playlistId: string, name: string) {
    showToast({
      message: `Delete "${name}"?`,
      detail: "This removes the playlist, not the songs.",
      tone: "error",
      actionLabel: "Delete",
      onAction: () => performDeletePlaylist(playlistId)
    });
  }

  async function saveQueue(name: string) {
    const playlistName = name.trim();
    if (!playlistName) {
      return;
    }
    await applyPlayerData(() => api.invoke("hololive:player:queue:save", { name: playlistName }), "Queue saved");
    setQueueNameDraft("New playlist");
    setSavingQueue(false);
  }

  async function reorderQueueItems(itemIds: string[]) {
    await applyPlayerData(() => api.invoke("hololive:player:queue:reorder", { itemIds }));
  }

  async function reorderPlaylistItems(playlistId: string, itemIds: string[]) {
    await applyPlayerData(() =>
      api.invoke("hololive:player:playlist-item:reorder", {
        playlistId,
        itemIds
      })
    );
  }

  async function removeQueueItem(item: HololiveMusicResolvedItem) {
    let undoResponse: { undoToken?: string | null; undoLabel?: string | null } | null = null;
    await applyPlayerData(async () => {
      const response = await api.invoke("hololive:player:queue:remove", { itemId: item.id });
      undoResponse = response;
      return response.data;
    }, "Removed from queue");
    if (undoResponse) {
      showPlayerUndoToast(undoResponse, "Removed from queue");
    }
  }

  async function removePlaylistItem(item: HololiveMusicResolvedItem) {
    let undoResponse: { undoToken?: string | null; undoLabel?: string | null } | null = null;
    await applyPlayerData(async () => {
      const response = await api.invoke("hololive:player:playlist-item:remove", { itemId: item.id });
      undoResponse = response;
      return response.data;
    }, "Removed from playlist");
    if (undoResponse) {
      showPlayerUndoToast(undoResponse, "Removed from playlist");
    }
  }

  const [downloading, setDownloading] = useState<"mp3" | "thumbnail" | null>(null);
  async function download(kind: "mp3" | "thumbnail") {
    if (!currentVideoId || downloading) return;
    setDownloading(kind);
    const title = currentItem?.youtubeVideoId === currentVideoId ? itemTitle(currentItem) : currentVideoId;
    try {
      const {saved} = await api.invoke("player:download", {videoId: currentVideoId, title, kind});
      if (saved) showToast({message: kind === "mp3" ? "MP3 saved" : "Thumbnail saved", detail: title, tone: "success"});
    } catch (error) {
      showToast({message: "Download failed", detail: error instanceof Error ? error.message : "Try again.", tone: "error"});
    } finally { setDownloading(null); }
  }


  const actions = { playlists: userPlaylists, onPlaylistAdd: addSongToPlaylist, onMarkerChange: setMarker, onExclude: excludeSong };
  const artist = talents.find(t => t.id === currentItem?.music?.idolId);
  const currentTitle = currentItem ? itemTitle(currentItem) : "Nothing selected";
  const upcoming = state?.repeatMode === "one" && state.autoplayEnabled ? currentItem : nextItem;
  const filtered = topicId !== "all" || libraryTalentId !== "all" || libraryCollabScope !== "all" || librarySort !== "newest";
  const bulkDisabled = loading || !visibleLibraryCount || bulkActionPending !== null;

  function showSource() {
    if (upcoming && activePlaylist?.items?.some(item => item.id === upcoming.id)) {
      setTab("Playlists");
      setExpandedPlaylistId(activePlaylist.id);
      setSelectedPlaylistId(activePlaylist.id);
    } else {
      setTab("Queue");
    }
  }

  function playlistControls(playlist: HololiveMusicPlaylist) {
    const disabled = !playlist.items?.some(item => item.available);
    return (
      <div className="hololive-playlist-row-actions">
        <button type="button" disabled={disabled} onClick={() => void playPlaylistItem(playlist.id)}
          title="Play playlist" aria-label={"Play " + playlist.name}><Play fill="currentColor" /></button>
        <button type="button" onClick={() => void shufflePlaylist(playlist)} disabled={disabled}
          title="Shuffle play" aria-label={"Shuffle play " + playlist.name}><Shuffle /></button>
        {expandedPlaylistId===playlist.id && <button type="button" aria-label={"Import from YouTube into "+playlist.name}
          onClick={()=>setImporting(true)}><ListVideo/></button>}
        {!playlist.systemId && <>
          <button type="button" onClick={() => startRenamePlaylist(playlist.id, playlist.name)}
            title="Rename playlist" aria-label={"Rename " + playlist.name}><Pencil /></button>
          <button type="button" className="danger" onClick={() => deletePlaylist(playlist.id, playlist.name)}
            title="Delete playlist" aria-label={"Delete " + playlist.name}><Trash2 /></button>
        </>}
      </div>
    );
  }

  return (
    <section className="hololive-page hololive-player-page hololive-player-layout" aria-label="Hololive YouTube playlist player"
      data-layout={layout} data-playing={playing}>
      <header className="hs-header">
        <HololiveViewSwitch />
        <label className="hololive-library-search">
          <Search size={16} />
          <input type="search" ref={searchRef} value={query} aria-label="Search songs or artists" placeholder="Search songs or artists"
            onFocus={() => {
              setTab("Library");
              if (layout === "watch") setLayout("split");
            }}
            onChange={event => {
              setQuery(event.target.value);
              setLibraryPage(0);
            }} />
          {!query && <kbd>/</kbd>}
        </label>
      </header>

      <PlayerSplit layout={layout}>
        <section id="hs-video-pane" className="hololive-player-main" aria-label="YouTube player">
          {currentVideoId && <div className="hs-glow" style={{ backgroundImage: 'url("' + thumbnail(currentVideoId) + '")' }} />}
          <div className={"hololive-youtube-frame hololive-youtube-frame-anchor" + (currentVideoId ? "" : " empty")} />
          <div className="hs-details">
            <div className="hololive-now-playing">
              <div className="hs-meta">
                <strong title={currentTitle}>{currentTitle}</strong>
                {currentItem && <small title={itemMeta(currentItem)}>
                  {artist && <img alt="" src={artist.cachedIconUrl || artist.iconUrl} />}
                  <span>{currentItem.music?.channelName ?? itemMeta(currentItem)}</span>
                </small>}
              </div>
              {currentItem?.music && <TrackButtons key={currentVideoId} now row={currentItem.music} actions={actions}>
                <button type="button" disabled={!!downloading} aria-label="Download" aria-expanded={downloads}
                  aria-busy={!!downloading} onClick={() => setDownloads(!downloads)}><Download /></button>
                {downloads && <PlayerPopover onClose={() => setDownloads(false)}>
                  <button type="button" className="hs-menu-item" onClick={() => {setDownloads(false); void download("mp3");}}>
                    <FileMusic /> Download MP3
                  </button>
                  <button type="button" className="hs-menu-item" onClick={() => {setDownloads(false); void download("thumbnail");}}>
                    <ImageDown /> Download thumbnail
                  </button>
                </PlayerPopover>}
              </TrackButtons>}
            </div>
            <PlayerTransport layout={layout} onLayout={setLayout} />
          </div>
          {layout === "split" && (
            <div className="hs-upcoming">
              {upcoming ? (
                <button className="hs-peek" type="button" onClick={showSource}>
                  <Cover id={upcoming.youtubeVideoId} />
                  <span><small>{upcoming === currentItem ? "Repeating" : "Up next"}</small>
                    <strong>{itemTitle(upcoming)}</strong>
                    <em>{upcoming.music?.channelName}</em>
                  </span>
                </button>
              ) : <button type="button" className="hs-peek" aria-label="Open playlists"
                onClick={() => { setTab("Playlists"); setExpandedPlaylistId(null); }}>
                <ListMusic /><span>Playlists</span>
              </button>}
              <button type="button" className="hs-open-queue" onClick={() => setTab("Queue")} aria-label="Open queue">
                <ListMusic />{queue.length}<ChevronRight />
              </button>
            </div>
          )}
        </section>

        <section className="hs-browser" hidden={layout === "watch"} aria-label="Music browser">
          <div className="hs-tabs">
            {(["Library", "Playlists", "Queue"] as const).map(name => (
              <button key={name} type="button" aria-label={name} aria-pressed={tab === name}
                onClick={() => {setTab(name); if (name === "Playlists" && tab === name) setExpandedPlaylistId(null);}}>
                {name}{name === "Queue" && <span>{queue.length}</span>}
              </button>
            ))}
            <button type="button" aria-label={layout === "split" ? "Expand browser" : "Show video"}
              onClick={() => setLayout(layout === "split" ? "browse" : "split")}>
              {layout === "split" ? <Maximize2 /> : <PanelLeftOpen />}
            </button>
          </div>

          <section className="hololive-library-panel" aria-label="Music library" hidden={tab !== "Library"}>
            <div className="hs-actions" ref={bulkActionsRef}>
              <button className="hs-text primary" type="button" disabled={bulkDisabled}
                title="Play visible songs from the top" onClick={() => void playVisibleLibrarySongs()}>
                <Play fill="currentColor" /> Play visible
              </button>
              <button className="hs-text" type="button" disabled={bulkDisabled} title="Shuffle visible songs"
                onClick={() => void playVisibleLibrarySongs(true)}><Shuffle />Shuffle</button>
              <div className="hs-spacer" />
              <button type="button" disabled={bulkDisabled} title="Add visible songs to queue"
                onClick={() => void queueVisibleLibrarySongs()}><ListPlus /></button>
              <button type="button" aria-expanded={bulkPlaylistOpen} disabled={bulkDisabled || !userPlaylists.length}
                title={userPlaylists.length ? "Add visible songs to playlist" : "Create a playlist first"}
                onClick={() => setBulkPlaylistOpen(!bulkPlaylistOpen)}><ListMusic /></button>
              {bulkPlaylistOpen && <PlayerPopover onClose={() => setBulkPlaylistOpen(false)}>
                <HololivePlaylistMenu ariaLabel="Choose playlist for visible songs" className="hs-list-picker"
                  disabled={bulkActionPending !== null} playlists={userPlaylists} onSelect={id => void addVisibleSongsToPlaylist(id)} />
              </PlayerPopover>}
              <div ref={filterRef} className="hs-filter">
                <button type="button" aria-label="Filter and sort" aria-expanded={filters} className={filtered ? "active" : ""}
                  onClick={() => setFilters(!filters)}><SlidersHorizontal /></button>
                {filters && <div className="hololive-library-tools">
                  <CompactSelect<HololiveMusicTopic | "all">
                    className="hololive-select-wrap hololive-topic-select"
                    ariaLabel="Song type"
                    value={topicId}
                    options={[
                      { value: "all", label: "All" },
                      { value: "Original_Song", label: "Originals" },
                      { value: "Music_Cover", label: "Covers" }
                    ]}
                    onChange={(value) => {
                      setTopicId(value);
                      setLibraryPage(0);
                    }}
                  />
                  <CompactSelect<HololiveMusicLibrarySort>
                    className="hololive-select-wrap hololive-sort-select"
                    ariaLabel="Sort songs"
                    value={librarySort}
                    options={LIBRARY_SORT_OPTIONS}
                    onChange={(value) => {
                      setLibrarySort(value);
                      setLibraryPage(0);
                    }}
                  />
                  <div
                    className={["hololive-talent-filter", talentFilterOpen ? "open" : ""].filter(Boolean).join(" ")}
                    ref={talentFilterRef}
                    onBlur={(event) => {
                      const nextFocus = event.relatedTarget;
                      if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
                        setTalentFilterOpen(false);
                        setTalentFilterQuery("");
                      }
                    }}
                  >
                    <input
                      role="combobox"
                      aria-label="Talent"
                      aria-expanded={talentFilterOpen}
                      aria-controls="hololive-player-talent-filter-listbox"
                      aria-autocomplete="list"
                      value={talentFilterOpen ? talentFilterQuery : selectedTalentLabel}
                      placeholder={selectedTalentLabel}
                      onFocus={() => {
                        setTalentFilterOpen(true);
                        setTalentFilterQuery("");
                      }}
                      onChange={(event) => {
                        setTalentFilterQuery(event.target.value);
                        setTalentFilterOpen(true);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setTalentFilterOpen(false);
                          setTalentFilterQuery("");
                        } else if (event.key === "Enter") {
                          const nextTalent = filteredTalentOptions[0];
                          if (nextTalent) {
                            event.preventDefault();
                            selectLibraryTalent(nextTalent.value);
                          }
                        }
                      }}
                      className="hololive-talent-filter-input"
                    />
                    <ChevronDown className="hololive-talent-filter-chevron" size={13} aria-hidden="true" />
                    {talentFilterOpen ? (
                      <div id="hololive-player-talent-filter-listbox" className="hololive-talent-filter-menu" role="listbox" aria-label="Talent">
                        {filteredTalentOptions.map((option) => (
                          <button
                            type="button"
                            key={option.value}
                            role="option"
                            aria-selected={option.value === libraryTalentId}
                            className={option.value === libraryTalentId ? "selected" : ""}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => selectLibraryTalent(option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                        {filteredTalentOptions.length === 0 ? <span className="hololive-talent-filter-empty">No talents found</span> : null}
                      </div>
                    ) : null}
                  </div>
                  <CompactSelect<HololiveMusicLibraryCollabScope>
                    className="hololive-select-wrap hololive-scope-select"
                    ariaLabel="Collaboration scope"
                    value={libraryCollabScope}
                    options={LIBRARY_SCOPE_OPTIONS}
                    onChange={(value) => {
                      setLibraryCollabScope(value);
                      setLibraryPage(0);
                    }}
                  />
                  <button type="button" className="hs-text" onClick={() => {
                    setTopicId("all"); setLibrarySort("newest"); setLibraryCollabScope("all"); selectLibraryTalent("all");
                  }}>Reset</button>
                </div>}
              </div>
            </div>
            {filtered && <div className="hs-chips">
              {topicId !== "all" && <button type="button" onClick={() => {setTopicId("all"); setLibraryPage(0);}}>
                {topicId === "Original_Song" ? "Originals" : "Covers"} <X /></button>}
              {libraryTalentId !== "all" && <button type="button" onClick={() => selectLibraryTalent("all")}>{selectedTalentLabel} <X /></button>}
              {libraryCollabScope === "solo" && <button type="button" onClick={() => {setLibraryCollabScope("all"); setLibraryPage(0);}}>Solo <X /></button>}
              {librarySort !== "newest" && <button type="button" onClick={() => {setLibrarySort("newest"); setLibraryPage(0);}}>
                {LIBRARY_SORT_OPTIONS.find(opt => opt.value === librarySort)?.label} <X /></button>}
            </div>}
            <div className="hololive-library-list" ref={libraryList} aria-busy={loading}>
              {visibleLibraryRows.map(row => {
                const active = row.youtubeVideoId === currentVideoId;
                return (
                  <div key={row.youtubeVideoId} className={"hs-track hololive-library-row" + (active ? " playing" : "")}>
                    <button type="button" title="Play now" className="hs-library-song" aria-label={"Play " + songTitle(row)}
                      onClick={() => active && state?.playbackSourceType === "library" ? togglePlayPause() : void playVideoNow(row.youtubeVideoId)}>
                      <Cover id={row.youtubeVideoId} active={active} />
                      <SongLabel row={row} />
                    </button>
                    <TrackButtons row={row} actions={actions} onNext={() => void queueVideo(row.youtubeVideoId, "next")}>
                      <button type="button" onClick={() => void queueVideo(row.youtubeVideoId, "end")} title="Add to queue"><Plus /></button>
                    </TrackButtons>
                  </div>
                );
              })}
              {library && !loading && !visibleLibraryCount && <p>No songs found.</p>}
            </div>
            <div className="hololive-library-footer">
              <div className="hololive-library-range" aria-live="polite">
                {library ? (
                  <>
                    <strong>{libraryTotal === 0 ? "0" : `${libraryPageStart}-${libraryPageEnd}`}</strong>
                    <span>{formatCount(library.total)} songs</span>
                  </>
                ) : (
                  <span>Loading songs</span>
                )}
              </div>
              <div className="hololive-library-pagination" aria-label="Song library pagination">
                <button
                  type="button"
                  onClick={() => setLibraryPage((page) => Math.max(page - 1, 0))}
                  disabled={libraryPage <= 0}
                  title="Previous page"
                  aria-label="Previous song page"
                >
                  <ChevronLeft size={11} strokeWidth={1.45} />
                </button>
                <span className="hololive-library-page-pill">
                  <span>Page</span>
                  <strong>{libraryPage + 1}</strong>
                  <span>of {libraryPageCount}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setLibraryPage((page) => Math.min(page + 1, libraryPageCount - 1))}
                  disabled={libraryPage >= libraryPageCount - 1}
                  title="Next page"
                  aria-label="Next song page"
                >
                  <ChevronRight size={11} strokeWidth={1.45} />
                </button>
                <label className="hololive-page-size-control">
                  <span>Rows</span>
                  <CompactSelect
                    className="hololive-select-wrap hololive-page-size-select"
                    ariaLabel="Songs per page"
                    value={String(libraryPageSize)}
                    options={LIBRARY_PAGE_SIZE_OPTIONS.map((option) => ({ value: String(option), label: String(option) }))}
                    onChange={(value) => {
                      setLibraryPageSize(Number(value));
                      setLibraryPage(0);
                    }}
                  />
                </label>
              </div>
            </div>
          </section>

          {tab === "Queue" && <section className="hololive-queue-panel" aria-label="Active queue">
            <div className="hs-actions">
              <span>{queue.length} {queue.length === 1 ? "song" : "songs"}</span>
              <div className="hs-spacer" />
              <button type="button" className="hs-text" disabled={!queue.length} title="Save queue"
                onClick={() => setSavingQueue(!savingQueue)}><Save /> Save playlist</button>
              <button type="button" disabled={!queue.length} title="Clear queue" aria-label="Clear queue"
                onClick={() => void applyPlayerData(() => api.invoke("hololive:player:queue:clear", null), "Queue cleared")}>
                <Trash2 />
              </button>
            </div>
            {savingQueue && queue.length > 0 && <NameForm label="Saved queue playlist name" submit="Save queue as playlist"
              value={queueNameDraft} setValue={setQueueNameDraft} save={saveQueue}
              cancel={() => {setSavingQueue(false); setQueueNameDraft("New playlist");}} />}
            <SongItemList items={queue} actions={actions}
              currentItemId={state?.playbackSourceType === "queue" ? state.currentQueueItemId : null}
              activeVideoId={currentVideoId} emptyText="No queued songs."
              onSelect={item => void loadQueueItem(item.id)} onPlayNow={item => void playQueueItem(item.id)}
              onRemove={item => void removeQueueItem(item)} onReorder={ids => void reorderQueueItems(ids)} />
          </section>}

          {tab === "Playlists" && <section ref={playlistPanel} className="hololive-playlist-panel" aria-label="Saved playlists">
            {!expandedPlaylistId && <div className="hs-actions pi-actions">
              <span>{data?.playlists.length ?? 0} {data?.playlists.length===1 ? "playlist" : "playlists"}</span>
              <div className="hs-spacer" />
              <button type="button" className="hs-text" aria-label="Import from YouTube" onClick={()=>setImporting(true)}>
                <ListVideo/> Import
              </button>
              <button type="button" className="hs-text" title="Create playlist" onClick={startCreatePlaylist}>
                <Plus /> New playlist
              </button>
            </div>}
            {creatingPlaylist && <NameForm label="New playlist name" submit="Create new playlist" value={playlistNameDraft}
              setValue={setPlaylistNameDraft} save={createPlaylist} cancel={() => setCreatingPlaylist(false)} />}
            <div className={"hololive-playlist-stack" + (expandedPlaylistId ? " detail" : "")}>
              {data?.playlists.map(playlist => {
                const expanded = playlist.id === expandedPlaylistId;
                if (expandedPlaylistId && !expanded) return null;
                return (
                  <div key={playlist.id} className={"hololive-playlist-entry" + (expanded ? " expanded" : "") +
                    (selectedPlaylist?.id === playlist.id ? " active" : "")}>
                    <div className="hololive-playlist-row">
                      <button type="button" className="hololive-playlist-toggle" aria-expanded={expanded}
                        onClick={() => togglePlaylist(playlist.id)}
                        onDoubleClick={() => { if (!playlist.systemId) startRenamePlaylist(playlist.id, playlist.name); }}>
                        {expanded ? <ArrowLeft /> : <PlaylistArt playlist={playlist} />}
                        <span className="hs-song-label">
                          <span title={playlist.name}>{playlist.name}</span>
                          <small><strong>{playlist.itemCount}</strong> {playlist.itemCount === 1 ? "song" : "songs"}</small>
                        </span>
                      </button>
                      {playlistControls(playlist)}
                    </div>
                    {renamingPlaylistId === playlist.id && <NameForm label={"Rename " + playlist.name}
                      submit="Save playlist name" value={playlistRenameDraft} setValue={setPlaylistRenameDraft}
                      save={name => renamePlaylist(playlist.id, name)} cancel={cancelRenamePlaylist} />}
                    {expanded && <SongItemList items={playlist.items ?? []} actions={actions}
                      emptyText="This playlist is empty." activeVideoId={currentVideoId}
                      currentItemId={activePlaylist?.id === playlist.id ? state?.currentPlaylistItemId : null}
                      onSelect={item => void playPlaylistItem(playlist.id, item.id, false)}
                      onPlayNow={item => void playPlaylistItem(playlist.id, item.id)}
                      onRemove={playlist.systemId ? undefined : item => void removePlaylistItem(item)}
                      onReorder={ids => void reorderPlaylistItems(playlist.id, ids)} />}
                  </div>
                );
              })}
            </div>
          </section>}
        </section>
      </PlayerSplit>
      {importing && <PlaylistImport talents={talents} playlists={data?.playlists ?? []} destination={expandedPlaylistId}
        refresh={()=>{void loadPlayerData(); refreshLibrary();}}
        close={id=>{setImporting(false); if (id) {setSelectedPlaylistId(id);setExpandedPlaylistId(id);}}}/>}
    </section>
  );
}

function NameForm({ label, submit, value, setValue, save, cancel }: {
  label: string;
  submit: string;
  value: string;
  setValue: (value: string) => void;
  save: (name: string) => Promise<void>;
  cancel: () => void;
}) {
  const [pending, setPending] = useState(false);
  return (
    <form className="hololive-playlist-create-row" onSubmit={event => {
      event.preventDefault();
      if (pending || !value.trim()) return;
      setPending(true);
      void save(value).finally(() => setPending(false));
    }}>
      <input autoFocus aria-label={label} value={value} onChange={event => setValue(event.target.value)}
        onFocus={event => event.target.select()} onKeyDown={event => { if (event.key === "Escape") cancel(); }} />
      <button type="submit" title={submit} disabled={pending || !value.trim()}><Save /></button>
      <button type="button" title="Cancel" onClick={cancel}><X /></button>
    </form>
  );
}
