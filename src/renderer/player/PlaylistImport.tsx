import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Heart, ListMusic, ListPlus, RotateCcw, X, ListVideo } from "lucide-react";
import type { HololiveIdol, HololiveMusicPlaylist, HololiveMusicTopic } from "../../shared/contracts";
import type { ImportChoice, ImportEntry, PlaylistProgress, PlaylistResult, PlaylistScan } from "../../shared/playlistImport";
import { api } from "../api";
import { formatHololiveDuration } from "../components/HololiveMusicText";
import { Cover } from "./PlayerSongs";
import "./PlaylistImport.css";

type Row = ImportEntry & { selected: boolean; target: string; name: string };
const filters = { all:"All", matched:"Matched", review:"Review", new:"New", skipped:"Skipped" };
const pageSize = 50;
const ready = (row: Row) => !!row.target && (row.target !== "custom" || !!(row.name.trim() && row.owner));
const watch = (id: string) => "https://www.youtube.com/watch?v=" + encodeURIComponent(id);
const describe = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method .*?: (?:Error: )?/, "") : "Try again.";

interface Props {
  talents: HololiveIdol[];
  playlists: HololiveMusicPlaylist[];
  destination: string | null;
  refresh: () => void;
  close: (playlist?: string) => void;
}

function SongLink({item}: {item: Pick<Row,"title"|"id"|"channel"|"duration">}) {
  return <div className="pi-source">
    <Cover id={item.id} />
    <div><a href={watch(item.id)} target="_blank" rel="noreferrer">{item.title}</a><small>{item.channel}</small></div>
    <time>{formatHololiveDuration(item.duration)}</time>
  </div>;
}

function Options({row,talents,patch}: {row: Row; talents: HololiveIdol[]; patch: (update:Partial<Row>)=>void}) {
  return <div className="pi-options">
    {row.candidates.map(item => <div className="pi-choice" key={item.id}>
      <input type="radio" aria-label={"Use " + item.title} checked={row.selected && row.target===item.id}
        onChange={()=>patch({target:item.id,selected:true})}/>
      <SongLink item={item} />
      <button type="button" className="hs-text" onClick={()=>patch({target:item.id,selected:true})}>
        {row.selected && row.target===item.id ? <><Check/> Selected</> : "Use existing"}</button>
    </div>)}
    {row.status!=="matched" && <>
      <label className="pi-as-custom"><input type="radio" checked={row.selected && row.target==="custom"}
        onChange={()=>patch({target:"custom",selected:true})}/>Add as custom</label>
      {row.target==="custom" && <div className="pi-fields">
        <input aria-label="Song title" placeholder="Song title" maxLength={500} value={row.name}
          onChange={e=>patch({name:e.target.value, selected:true})}/>
        <select aria-label="Talent" value={row.owner} required onChange={e=>patch({owner:e.target.value,selected:true})}>
          <option value="">Choose talent</option>
          {talents.map(t=><option key={t.id} value={t.id}>{t.displayName}</option>)}
        </select>
        <select aria-label="Song type" value={row.topic} onChange={e=>patch({topic:e.target.value as HololiveMusicTopic,selected:true})}>
          <option value="Original_Song">Original</option><option value="Music_Cover">Cover</option>
        </select>
      </div>}
    </>}
  </div>;
}

export function PlaylistImport({talents,playlists,destination,refresh,close}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const session = useRef("");
  const [input,setInput] = useState("");
  const [scan,setScan] = useState<PlaylistScan>();
  const [rows,setRows] = useState<Row[]>([]);
  const [busy,setBusy] = useState<"scan"|"save"|"undo"|null>(null);
  const [progress,setProgress] = useState<PlaylistProgress|null>(null);
  const [filter,setFilter] = useState<keyof typeof filters>("all");
  const [page,setPage] = useState(0);
  const [expanded,setExpanded] = useState(-1);
  const [confirm,setConfirm] = useState(false);
  const [name,setName] = useState("");
  const [create,setCreate] = useState(false);
  const [targets,setTargets] = useState<string[]>([]);
  const [favorites,setFavorites] = useState(false);
  const [error,setError] = useState("");
  const [result,setResult] = useState<PlaylistResult>();
  const [undone,setUndone] = useState(false);
  const sortedTalents = useMemo(()=>[...talents].sort((a,b)=>a.displayName.localeCompare(b.displayName)),[talents]);
  const lists = playlists.filter(p=>!p.systemId);
  const favoriteList = playlists.find(p=>p.systemId==="favorites");
  const selected = rows.filter(row=>row.selected && ready(row));
  const distinct = new Set(selected.map(r=>r.target==="custom"?r.id:r.target));
  const custom = selected.filter(r=>r.target==="custom").length;
  const rated = new Set(selected.filter(r=>r.candidates.some(c=>c.id===r.target && c.marker && c.marker!=="favorite")).map(r=>r.target)).size;
  const visible = rows.map((row,index)=>({row,index})).filter(({row})=>filter==="all" || row.status===filter);
  const selectable = visible.filter(({row})=>row.status==="matched" || row.status==="new" && ready(row) || row.status==="review" && ready(row));
  const all = selectable.length>0 && selectable.every(({row})=>row.selected);
  const review = scan && !confirm && !result;
  const pages = Math.ceil(visible.length/pageSize);
  const pending = rows.filter(row=>row.selected && !ready(row));
  const missing = (list?:HololiveMusicPlaylist) => distinct.size - (list?.items?.filter(i=>distinct.has(i.youtubeVideoId)).length ?? 0);
  const readyToSave = (!create || !!name.trim()) && (create || targets.length>0 || favorites);

  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{el.close(); if (session.current) void api.invoke("hololive:playlist-import:cancel",{session:session.current});};
  },[]);
  useEffect(()=>{
    if (!busy || busy==="undo") return;
    const id=session.current;
    const timer=window.setInterval(()=>{
      void api.invoke("hololive:playlist-import:progress",{session:id}).then(value=>{
        if (session.current===id) setProgress(value);
      }).catch(()=>{});
    },400);
    return ()=>window.clearInterval(timer);
  },[busy]);

  function dismiss() {
    if (busy==="undo") return;
    close(undone ? undefined : result?.playlists[0]);
  }
  async function read() {
    if (busy || !input.trim()) return;
    const id=crypto.randomUUID();
    session.current=id;
    setBusy("scan"); setError(""); setProgress(null);
    try {
      const next=await api.invoke("hololive:playlist-import:scan",{session:id,input});
      const match=destination || next.previousPlaylistId;
      const present=new Set(playlists.find(p=>p.id===match)?.items?.map(i=>i.youtubeVideoId));
      setRows(next.entries.map(row=>({...row, name:row.title,
        reason:row.status==="matched" && present.has(row.candidates[0].id) ? (match===favoriteList?.id?"Favorited":"In playlist") : row.reason,
        selected:row.status==="matched" && !present.has(row.candidates[0].id),
        target:row.status==="matched" ? row.candidates[0].id : row.status==="new" ? "custom" : ""})));
      setScan(next); setName(next.title); setFilter("all"); setPage(0); setExpanded(-1);
      setCreate(!match); setTargets(match && lists.some(p=>p.id===match) ? [match] : []);
      setFavorites(!!match && match===favoriteList?.id);
    } catch (e) {setError(describe(e));} finally {setBusy(null);}
  }

  async function save() {
    const choices: ImportChoice[] = selected.map(r=>r.target==="custom"
      ? {id:r.id,target:r.id,custom:{title:r.name.trim(),owner:r.owner,topic:r.topic}} : {id:r.id,target:r.target});
    setBusy("save"); setProgress(null); setError("");
    try {
      const saved=await api.invoke("hololive:playlist-import:save",{session:session.current, choices,
        favorites, playlists:targets, newName:create?name.trim():""});
      setResult(saved); refresh();
    } catch(e) {setError(describe(e));} finally {setBusy(null);}
  }

  async function undo() {
    if (!result?.undoToken) return;
    setBusy("undo"); setError("");
    try {
      await api.invoke("hololive:undo:apply",{token:result.undoToken});
      setUndone(true); refresh();
    } catch(e) {setError(describe(e));} finally {setBusy(null);}
  }

  function patch(index:number, update:Partial<Row>) {
    setRows(current=>current.map((r,i)=>i===index?{...r,...update}:r));
  }
  function toggleList(id:string) {
    setTargets(current=>current.includes(id)?current.filter(t=>t!==id):[...current,id]);
  }
  function toggleAll() {
    const indices=new Set(selectable.map(item=>item.index));
    setRows(current=>current.map((r,i)=> indices.has(i) ? {...r,selected:!all}:r));
  }
  function back() {
    setError("");
    if (confirm) setConfirm(false);
    else { void api.invoke("hololive:playlist-import:cancel",{session:session.current}); setScan(undefined); }
  }

  const heading = result ? undone?"Import undone":result.added?"Import complete":"No changes"
    : !scan?"Import from YouTube":confirm?"Add to":scan.title;
  return <dialog ref={dialog} className={"pi-dialog"+(review && !busy?" pi-review":"")} aria-label="Import from YouTube"
    onCancel={e=>{e.preventDefault();dismiss();}} onKeyDown={e=>e.stopPropagation()}>
    <header><ListVideo/><h2>{heading}</h2>{review && <span>{rows.length} videos</span>}
      <button aria-label="Close import" disabled={busy==="undo"} onClick={dismiss}><X/></button>
    </header>
    {busy ? <div className="pi-busy" role="status">
      <div>{progress?.label || (busy==="scan"?"Reading YouTube":busy==="save"?"Preparing import":"Undoing import")}
        {!!progress?.done && <span>{progress.done}{progress.total ? " / "+progress.total : ""}</span>}</div>
      <progress max={progress?.total || 1} value={progress?.total ? progress.done : undefined}/>
    </div> : result ? <div className="pi-summary">
      {undone ? "Your library has been restored." : <>
        <strong>{result.added} added</strong><span>{result.custom} custom</span>
        <span>{result.favorites} favorited</span><span>{result.skipped} skipped</span>
        {result.failed.length>0 && <details><summary>Couldn’t verify {result.failed.length}</summary>
          {result.failed.map((title,i)=><div key={i}>{title}</div>)}</details>}
      </>}
    </div> : !scan ?
      <div className="pi-input"><textarea aria-label="YouTube links" autoFocus rows={4} spellCheck={false} maxLength={1000000}
        placeholder="Paste a public or unlisted playlist URL, or video links" value={input} onChange={e=>setInput(e.target.value)}
        onKeyDown={e=>{if (e.key==="Enter" && !e.shiftKey) {e.preventDefault(); void read();}}}/></div>
    : !confirm ? <>
      <nav aria-label="Import filters">{(Object.keys(filters) as (keyof typeof filters)[]).map(key=>
        <button key={key} aria-pressed={filter===key} onClick={()=>{setFilter(key);setPage(0);setExpanded(-1);}}>
          {filters[key]} <span>{key==="all"?rows.length:rows.filter(r=>r.status===key).length}</span>
        </button>)}</nav>
      <div className="pi-tools">
        <label><input type="checkbox" checked={all} disabled={!selectable.length} onChange={toggleAll}
          ref={node=>{if(node)node.indeterminate=!all && selectable.some(item=>item.row.selected);}}/>
          {filter==="matched"?"Select all":filter==="new"?"Select with talent":"Select ready"}</label>
        {filter==="all" && <button onClick={()=>setRows(rows.map(r=>({...r,selected:r.status==="matched"})))}>Matched only</button>}
        {filter==="all" && rows.some(r=>r.status==="new" && ready(r)) &&
          <button onClick={()=>setRows(rows.map(r=>r.status==="new" && ready(r)?{...r,selected:true}:r))}>Include new</button>}
        {pages>1 && <div><button disabled={!page} aria-label="Previous import page" onClick={()=>setPage(page-1)}><ChevronLeft/></button>
          {page+1} / {pages}<button disabled={page+1>=pages} aria-label="Next import page" onClick={()=>setPage(page+1)}><ChevronRight/></button></div>}
      </div>
      <div className="pi-list" key={filter+page}>
        {!visible.length && <p>No songs here</p>}
        {visible.slice(page*pageSize,(page+1)*pageSize).map(({row,index})=>{
          const skip=row.status==="skipped";
          const open=expanded===index;
          const chosen=row.candidates.find(item=>item.id===row.target);
          const canExpand = !skip && (row.status!=="matched" || chosen?.id!==row.id);
          const action=chosen && row.status==="review" ? "Existing" : row.target==="custom" && row.selected
            ? row.owner?"Custom":"Choose talent" : row.reason;
          return <div key={index} className="pi-entry" data-open={open}>
            <div className="pi-row">
              <input type="checkbox" aria-label={"Select " + row.title} disabled={skip} checked={row.selected}
                onChange={()=>{if(!row.selected && row.status!=="matched")setExpanded(index);patch(index,{selected:!row.selected});}}/>
              <SongLink item={row}/>
              {chosen?.marker==="favorite" && <Heart aria-label="Favorited" fill="currentColor" className="pi-heart"/>}
              {canExpand ? <button className="pi-status" data-state={row.status} aria-expanded={open}
                onClick={()=>setExpanded(open?-1:index)}>{action}<ChevronDown/></button>
                : <span className="pi-static">{action}</span>}
            </div>
            {open && <Options row={row} talents={sortedTalents} patch={update=>patch(index,update)}/>}
          </div>;
        })}
      </div>
    </> : <div className="pi-targets">
      <label><input type="checkbox" checked={create} onChange={e=>setCreate(e.target.checked)}/><ListPlus/>New playlist</label>
      {create && <input aria-label="New playlist name" placeholder="Playlist name" value={name} maxLength={120} onChange={e=>setName(e.target.value)}/>}
      <label><input type="checkbox" checked={favorites} onChange={e=>setFavorites(e.target.checked)}/>
        <Heart className="pi-heart" fill="currentColor"/>Favorites<small>{missing(favoriteList)} new</small></label>
      {favorites && rated>0 && <p>Replaces {rated} existing {rated===1?"rating":"ratings"} with Favorite.</p>}
      {lists.map(list=><label key={list.id}><input type="checkbox" checked={targets.includes(list.id)} onChange={()=>toggleList(list.id)}/>
        <ListMusic/><span>{list.name}</span><small>{missing(list)} new</small></label>)}
    </div>}
    {error && <div className="pi-error" role="alert">{error}</div>}
    <footer>
      {busy ? <button className="hs-text" disabled={busy==="undo"} onClick={dismiss}>Cancel</button> :
      result ? <>{result.undoToken && !undone && <button onClick={undo}><RotateCcw/> Undo import</button>}
        <button className="hs-text primary" onClick={dismiss}>Done</button></> :
      !scan ? <><button onClick={dismiss}>Cancel</button><button className="hs-text primary" disabled={!input.trim()} onClick={read}>Scan</button></> :
      <><button onClick={back}><ChevronLeft/>Back</button>
        <span>{distinct.size} selected{custom>0 && " · "+custom+" custom"}</span>
        {pending.length>0 && <button className="pi-pending" onClick={()=>{
          const index=rows.indexOf(pending[0]);setFilter("all");setPage(Math.floor(index/pageSize));setExpanded(index);
          requestAnimationFrame(()=>dialog.current?.querySelector(".pi-entry[data-open=true]")?.scrollIntoView({block:"nearest"}));
        }}>{pending.length} incomplete</button>}
        {confirm ? <button className="hs-text primary" disabled={!readyToSave} onClick={save}>Import</button>
          : <button className="hs-text primary" disabled={!distinct.size || !!pending.length} onClick={()=>setConfirm(true)}>Continue</button>}</>}
    </footer>
  </dialog>;
}
