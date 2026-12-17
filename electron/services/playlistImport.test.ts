import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseService } from "./database";
import { PlaylistImporter } from "./playlistImport";
import { parseImportInput, readVideo, type PlaylistReader, type VideoDetails } from "./youtubePlaylist";
import { EXCLUDED_HOLODEX_CHANNEL_IDS } from "../../src/modules/hololive/music/types";
import type { PlaylistCommit } from "../../src/shared/playlistImport";

const original = "ohMBQsgkKMk", live = "_9r0xFCiU2Y", mirror="other000001", blocked="hidden00001", extra="extra000001";
const channelId = "UCdxOqA9jmSBN9VidinCL54Q";
const link = "https://youtube.com/playlist?list=PL1234567890abc";
function video(id:string, title="La Roja", duration=182):VideoDetails {
  return {id,title,channelId,channel:"Hakos Baelz",duration};
}
const exact = {id:original,target:original};
const added = {id:live,target:live,custom:{title:"La Roja Live Version",owner:"hakos-baelz",topic:"Original_Song" as const}};
const request:PlaylistCommit = {session:"scan",newName:"Mix",playlists:[],favorites:true,choices:[exact,added]};
const tables = ["hololive_music_marker_keys","hololive_music_videos","hololive_music_video_stats",
  "hololive_music_playlists","hololive_music_playlist_items","hololive_music_queue_items","hololive_music_player_state",
  "catalog_items","item_tags","source_refs","tracked_entries","hololive_music_exclusions","hololive_bracket_entries"];
function snapshot() {
  return Object.fromEntries(tables.map(t=>[t,db.select("SELECT * FROM "+t+" ORDER BY 1,2")]));
}
let db:DatabaseService, service:PlaylistImporter, source:VideoDetails[], reader:PlaylistReader;
beforeEach(async()=>{
  db=new DatabaseService("unused-import-test.sqlite",undefined,{persistWrites:false,createBackups:false});
  await db.init();
  db.upsertHololiveCustomSong({youtubeUrl:"https://youtu.be/"+original,title:"La Roja",songName:"La Roja",
    ownerIdolIds:["hakos-baelz"],channelId,channelName:"Hakos Baelz",durationSeconds:182,topicId:"Original_Song",publishedAt:"2024-02-29"});
  db.run("UPDATE hololive_music_videos SET source_kind='official'");
  db.getHololiveMusicPlayerData();
  source=[video(original),video(live,"La Roja Live Version",265)];
  reader={
    list:vi.fn(async()=>({title:"Music",videos:source})),
    details:vi.fn(async(ids:string[])=>new Map(source.filter(v=>ids.includes(v.id)).map(v=>[v.id,
      {...v,verified:true,published:"2025-08-24",views:400}])))
  };
  service=new PlaylistImporter(db,reader);
});

describe("keyless playlist input",()=>{
  it("accepts music, video and shared playlist links, preserving order",()=>{
    expect(parseImportInput("https://music.youtube.com/watch?v="+live+"&list=PL1234567890abc").playlist).toBe("PL1234567890abc");
    expect(parseImportInput("https://youtu.be/"+live+"\nhttps://www.youtube.com/watch?v="+original+"&t=2").ids).toEqual([live,original]);
    expect(()=>parseImportInput("https://example.com/watch?v="+live)).toThrow();
    expect(()=>parseImportInput("file://youtube.com/playlist?list=PL1234567890abc")).toThrow();
    expect(()=>parseImportInput(link+"%20--help")).toThrow();
    expect(()=>parseImportInput("https://www.youtube.com/playlist?list=RD1234567890")).toThrow();
  });
  it("requires full, public or unlisted, embeddable metadata for a custom song",()=>{
    const meta={id:live,title:"La Roja",channel_id:channelId,duration:182,upload_date:"20250824",availability:"unlisted",playable_in_embed:true};
    expect(readVideo(meta,true)).toMatchObject({verified:true,published:"2025-08-24"});
    expect(readVideo(meta,false).verified).toBe(false);
    expect(readVideo({id:live},false).unavailable).toBeTruthy();
    for(const bad of [{title:"[Private video]"},{title:"[Deleted video]"},{availability:"private"},{availability:null},
      {age_limit:18},{playable_in_embed:false},{playable_in_embed:null},{duration:0},{upload_date:""},{live_status:"is_upcoming"},{live_status:"is_live"}]) {
      expect(readVideo({...meta,...bad},true).verified).toBe(false);
    }
  });
  it("uses stored IDs for pasted links, verifies only missing ones, and never writes while scanning",async()=>{
    const before=snapshot();
    const result=await service.scan("scan","https://youtu.be/"+original+" https://youtu.be/"+live+" https://youtu.be/"+live);
    expect(reader.details).toHaveBeenCalledWith([live],expect.anything(),expect.anything());
    expect(result.entries.map(e=>e.status)).toEqual(["matched","review","skipped"]);
    expect(result.entries[1]).toMatchObject({owner:"hakos-baelz",candidates:[{id:original}]});
    expect(snapshot()).toEqual(before);
  });
});

describe("playlist matches and destinations",()=>{
  it("uses Topic artist names as suggestions and ignores unrelated songs with the same artist suffix",async()=>{
    db.run("UPDATE hololive_music_videos SET channel_id='UCgmPnx-EEeOrZSg5Tiw7ZRQ',title='La Roja / Hakos Baelz'");
    source[1].channel="Hakos Baelz - Topic";
    source.push(video(extra,"Another Song / Hakos Baelz"));
    const result=await service.scan("scan",link);
    expect(result.entries[1]).toMatchObject({status:"review",owner:"hakos-baelz",candidates:[{id:original}]});
    expect(result.entries[2].status).toBe("new");
  });
  it("requires manual review for live takes even with a stale duplicate record and equal duration",async()=>{
    source[1].duration=182;
    source.push(video(mirror),video(extra,"La Roja / THE FIRST TAKE"),video(blocked));
    for(const v of source.slice(1)) db.run("INSERT INTO hololive_music_duplicate_removals (removed_youtube_video_id,removed_title,kept_youtube_video_id,reason,updated_at) VALUES (?,?,?,'topic_duplicate_of_non_topic','today')",[v.id,v.title,original]);
    db.run("INSERT INTO hololive_music_exclusions(youtube_video_id,created_at) VALUES (?,'today')",[blocked]);
    source.push({...video("member00001"),channelId:[...EXCLUDED_HOLODEX_CHANNEL_IDS][0]});
    const result=await service.scan("scan",link);
    expect(result.entries.map(e=>e.reason)).toEqual(["Matched","Review","Verified","Review","Excluded","Excluded"]);
    const saved=await service.save({...request,choices:[exact,{id:mirror,target:original},{id:live,target:original}]});
    expect(saved).toMatchObject({added:1,skipped:5,favorites:1});
    expect(db.getHololiveMusicPlayerData().playlists[1].items).toHaveLength(1);
  });
  it("imports in source order into multiple lists, keeps ratings separate and undoes only its own changes",async()=>{
    const first=db.insertMusicPlaylist("First"), second=db.insertMusicPlaylist("Second");
    db.addHololiveMusicPlaylistItem({playlistId:first,youtubeVideoId:original});
    db.addHololiveMusicQueueItem({youtubeVideoId:original,placement:"now"});
    db.setHololiveMusicMarker({youtubeVideoId:original,marker:"like"});
    const before=snapshot();
    source.reverse();
    await service.scan("scan",link);
    const saved=await service.save({...request,playlists:[first,second]});
    expect(saved).toMatchObject({added:2,custom:1,favorites:2,skipped:0});
    const player=db.getHololiveMusicPlayerData();
    for(const list of player.playlists)expect(list.items?.map(i=>i.youtubeVideoId)).toEqual(list.id===first?[original,live]:[live,original]);
    expect(player.queue[0].youtubeVideoId).toBe(original);
    expect(db.listHololiveMusicRows({youtubeVideoIds:[live]})[0]).toMatchObject({sourceKind:"user",viewCount:400,marker:"favorite"});
    db.setSetting("unrelated","keep");
    db.applyHololiveUndo(saved.undoToken!);
    expect(db.getSettings().unrelated).toBe("keep");
    expect(snapshot()).toEqual(before);
    expect(db.select("PRAGMA foreign_key_check")).toEqual([]);
  });
  it("keeps a previously favorited original separate from its custom version on reimport",async()=>{
    db.setHololiveMusicMarker({youtubeVideoId:original,marker:"favorite"});
    db.run("UPDATE hololive_music_marker_keys SET favorite_position=7 WHERE marker_key NOT LIKE 'video:%'");
    await service.scan("scan",link);
    const saved=await service.save({...request,favorites:false});
    const existing=await service.scan("scan",link);
    expect(existing.previousPlaylistId).toBe(saved.playlists[0]);
    expect(existing.entries.map(e=>e.reason)).toEqual(["Matched","Custom"]);
    expect(existing.entries[1].candidates[0].marker).toBeNull();
    const before=snapshot();
    expect(await service.save({...request,newName:"",playlists:saved.playlists,favorites:false,choices:[exact,{id:live,target:live}]})).toMatchObject({added:0,skipped:2});
    expect(snapshot()).toEqual(before);
    db.applyHololiveUndo(saved.undoToken!);
    expect((await service.scan("check",link)).previousPlaylistId).toBeUndefined();
    expect(db.getHololiveMusicPlayerData().playlists[0].items?.map(i=>i.youtubeVideoId)).toEqual([original]);
    expect(db.select("SELECT favorite_position FROM hololive_music_marker_keys WHERE marker_key NOT LIKE 'video:%'")).toEqual([{favorite_position:7}]);
  });
  it("skips unverified items without creating empty lists",async()=>{
    const before=snapshot();
    await service.scan("scan",link);
    reader.details=async()=>new Map();
    const result=await service.save({...request,choices:[added]});
    expect(result).toMatchObject({added:0,failed:["La Roja Live Version"]});
    expect(snapshot()).toEqual(before);
  });
  it("refuses forged targets, stale choices, double submits and removed destinations",async()=>{
    await service.scan("scan",link);
    await expect(service.save({...request,choices:[{id:live,target:extra}]})).rejects.toThrow();
    await expect(service.save({...request,playlists:["deleted"]})).rejects.toThrow();
    db.excludeHololiveMusicVideo({youtubeVideoId:original});
    const before=snapshot();
    await expect(service.save(request)).rejects.toThrow();
    expect(snapshot()).toEqual(before);
    await service.scan("other",link);
    await expect(service.save(request)).rejects.toThrow();
  });
  it("rolls back earlier customs if a later write fails",async()=>{
    source.push(video(extra,"Another song"));
    const before=snapshot();
    await service.scan("scan",link);
    await expect(service.save({...request,choices:[added,{id:extra,target:extra,custom:{...added.custom,owner:"invalid"}}]})).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });
  it("never undoes later personal edits or partially rolls back an import",async()=>{
    await service.scan("scan",link);
    const result=await service.save(request);
    db.setHololiveMusicMarker({youtubeVideoId:live,marker:"neutral"});
    const after=snapshot();
    expect(()=>db.applyHololiveUndo(result.undoToken!)).toThrow();
    expect(snapshot()).toEqual(after);
  });
  it("protects a rating changed while reviewing and cannot apply the same selection twice",async()=>{
    await service.scan("scan",link);
    db.setHololiveMusicMarker({youtubeVideoId:original,marker:"like"});
    const before=snapshot();
    await expect(service.save(request)).rejects.toThrow(/changed/);
    expect(snapshot()).toEqual(before);
    await service.scan("scan",link);
    await service.save(request);
    const saved=snapshot();
    await expect(service.save(request)).rejects.toThrow();
    expect(snapshot()).toEqual(saved);
  });
  it("cancels even if the metadata reader finishes after cancellation",async()=>{
    await service.scan("scan",link);
    const before=snapshot();
    reader.details=async()=>{service.cancel("scan");return new Map();};
    await expect(service.save(request)).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });
});
