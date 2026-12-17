import type { HololiveMusicMarker, HololiveMusicTopic } from "./contracts";

export interface ImportVideo {
  id: string;
  title: string;
  channel: string;
  channelId: string;
  duration: number | null;
  unavailable?: string;
}

export interface ImportCandidate {
  id: string;
  title: string;
  channel: string;
  duration: number | null;
  marker: HololiveMusicMarker | null;
  custom: boolean;
}

export interface ImportEntry extends ImportVideo {
  status: "matched" | "review" | "new" | "skipped";
  reason: string;
  candidates: ImportCandidate[];
  owner: string;
  topic: HololiveMusicTopic;
}

export interface PlaylistScan {
  title: string;
  previousPlaylistId?: string;
  entries: ImportEntry[];
}

export interface ImportChoice {
  id: string;
  target: string;
  custom?: { title: string; owner: string; topic: HololiveMusicTopic };
}

export interface PlaylistCommit {
  session: string;
  choices: ImportChoice[];
  newName: string;
  playlists: string[];
  favorites: boolean;
}

export interface PlaylistResult {
  added: number;
  favorites: number;
  custom: number;
  skipped: number;
  failed: string[];
  playlists: string[];
  undoToken?: string;
}

export interface PlaylistProgress {
  label: string;
  done: number;
  total: number;
}
