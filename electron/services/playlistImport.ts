import { createHash } from "node:crypto";
import type { ImportChoice, PlaylistCommit, PlaylistProgress, PlaylistScan } from "../../src/shared/playlistImport";
import type { HololiveCustomSongUpsertRequest } from "../../src/shared/ipc";
import { isExcludedHolodexChannelId } from "../../src/modules/hololive/music/types";
import type { DatabaseService } from "./database";
import { parseImportInput, type PlaylistReader, type VideoDetails } from "./youtubePlaylist";
import { playlistIndex } from "./playlistMatch";
import { savePlaylistImport } from "./playlistImportSave";

type Session = {
  id:string; controller:AbortController; progress:PlaylistProgress; scan?: PlaylistScan;
  videos:VideoDetails[]; saving:boolean; started:number; source?:string;
};

export class PlaylistImporter {
  private current?: Session;
  constructor(private db: DatabaseService, private reader: PlaylistReader) {}

  progress(id: string) {
    return this.current?.id === id ? this.current.progress : null;
  }

  cancel(id: string) {
    if (this.current?.id !== id) return;
    this.current.controller.abort();
    this.current = undefined;
  }

  async scan(id:string, input:string): Promise<PlaylistScan> {
    if (this.current?.saving) throw new Error("An import is already in progress.");
    if (this.current) this.cancel(this.current.id);
    const {playlist, ids} = parseImportInput(input);
    const session: Session = {id, controller:new AbortController(), started:Date.now(), videos:[], saving:false,
      progress:{label:"Reading playlist",done:0,total:0}};
    this.current = session;
    const {signal} = session.controller;
    let title = "YouTube import";
    if (playlist) {
      session.source = createHash("sha256").update(playlist).digest("hex");
      const list = await this.reader.list(playlist,signal,(done,total) => {
        session.progress = {label:"Reading playlist",done,total};
      });
      title = list.title.slice(0,120);
      session.videos = list.videos;
    } else {
      const index = playlistIndex(this.db);
      const missing = [...new Set(ids.filter(key => !index.local(key)))];
      session.progress = {label:"Checking videos", done:0,total:missing.length};
      const metadata = await this.reader.details(missing,signal,done => session.progress.done = done);
      session.videos = ids.map(key => index.local(key) ?? metadata.get(key) ??
        {id:key, title:key,channel:"",channelId:"",duration:null,unavailable:"Unverified"});
    }
    signal.throwIfAborted();
    session.progress = {label:"Matching songs",done:0,total:session.videos.length};
    const entries = playlistIndex(this.db).match(session.videos);
    const previousPlaylistId = session.source ? this.db.select<{id:string}>(
      "SELECT p.id FROM hololive_music_playlists p JOIN settings s ON s.key='internal.youtubePlaylist.'||p.id " +
      "WHERE s.value=? ORDER BY p.created_at DESC LIMIT 1",[session.source])[0]?.id : undefined;
    session.scan = {title, entries, previousPlaylistId};
    return session.scan;
  }

  async save(input:PlaylistCommit) {
    const session = this.current;
    if (!session?.scan || session.id !== input.session || session.saving ||
        Date.now()-session.started > 60*60*1000) throw new Error("Scan the playlist again.");
    session.saving = true;
    try {
      const {signal} = session.controller;
      const selection = new Map(input.choices.map(item => [item.id,item]));
      const chosen = session.scan.entries.filter(row => row.status !== "skipped" && selection.has(row.id));
      if (!chosen.length || chosen.length !== selection.size || selection.size !== input.choices.length) {
        throw new Error("Select songs from the current scan.");
      }
      const pending: string[] = [];
      for (const row of chosen) {
        const choice = selection.get(row.id)!;
        if (choice.custom) {
          if (row.status === "matched" || choice.target !== row.id) throw new Error("Use the existing song.");
          pending.push(row.id);
        } else if (!row.candidates.some(item => item.id === choice.target)) throw new Error("Select a suggested recording.");
      }
      const verified = new Map(session.videos.filter(v => v.verified && Date.now()-session.started < 300000).map(v=>[v.id,v]));
      const verify = pending.filter(id => !verified.has(id));
      session.progress = {label:"Checking custom songs",done:0,total:verify.length};
      if (verify.length) {
        const details = await this.reader.details(verify,signal,done => session.progress.done = done);
        for (const [key,value] of details) verified.set(key,value);
      }
      signal.throwIfAborted();
      // A catalog refresh, exclusion or edit may have happened during review.
      const latest = playlistIndex(this.db).match(session.videos);
      const available = new Map(latest.filter(row=>row.status!=="skipped").map(row=>[row.id,row]));
      const ids = new Set<string>(), failed: string[] = [];
      const custom = new Map<string,HololiveCustomSongUpsertRequest>();
      for (const row of chosen) {
        const choice:ImportChoice = selection.get(row.id)!;
        const current = available.get(row.id);
        const target = current?.candidates.find(item=>item.id===choice.target);
        const previous = row.candidates.find(item=>item.id===choice.target);
        if (!current || current.status !== row.status || (!choice.custom && (!target ||
            (input.favorites && target.marker !== previous?.marker)))) {
          throw new Error("The library changed. Scan again.");
        }
        if (choice.custom) {
          const video = verified.get(row.id);
          if (!video?.verified || video.id !== row.id || isExcludedHolodexChannelId(video.channelId)) {
            failed.push(row.title);
            continue;
          }
          custom.set(row.id,{ youtubeUrl:"https://youtu.be/"+row.id, title:video.title,
            songName:choice.custom.title, topicId:choice.custom.topic, ownerIdolIds:[choice.custom.owner],
            channelId:video.channelId, channelName:video.channel, durationSeconds:video.duration,
            publishedAt:video.published, viewCount:video.views });
        }
        ids.add(choice.target);
      }
      session.progress = {label:"Saving",done:0,total:0};
      const result = savePlaylistImport(this.db,input,[...ids],custom,session.videos.length,failed,session.source);
      this.current = undefined;
      return result;
    } finally {
      session.saving = false;
    }
  }
}
