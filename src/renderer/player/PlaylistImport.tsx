import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, ChevronDown, ChevronLeft, ChevronRight, Heart, ListMusic, ListPlus, RotateCcw, X, ListVideo } from "lucide-react";
import type { HololiveIdol, HololiveMusicPlaylist, HololiveMusicTopic } from "../../shared/contracts";
import type { ImportChoice, ImportEntry, PlaylistProgress, PlaylistResult, PlaylistScan } from "../../shared/playlistImport";
import { api } from "../api";
import { formatHololiveDuration } from "../components/HololiveMusicText";
import { Cover } from "./PlayerSongs";
import "./PlaylistImport.css";

type Row = ImportEntry & { selected: boolean; target: string; name: string };
const filters = { all:"All", matched:"Matched", review:"Review", new:"New", skipped:"Skipped" };
const categories = Object.keys(filters) as (keyof typeof filters)[];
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
  return <>
    <Cover id={item.id} />
    <div className="pi-source">
      <a href={watch(item.id)} target="_blank" rel="noreferrer">{item.title}</a>
      {item.channel && <small>{item.channel}</small>}
    </div>
    <time>{formatHololiveDuration(item.duration)}</time>
  </>;
}

function Options({row,talents,patch}: {row: Row; talents: HololiveIdol[]; patch: (update:Partial<Row>)=>void}) {
  return <div className="pi-options">
    {row.candidates.map(item => {
      const active = row.selected && row.target===item.id;
      return <div className="pi-choice" key={item.id}>
        <SongLink item={item}/>
        {item.marker==="favorite" && <Heart aria-label="Favorited" fill="currentColor" className="pi-heart"/>}
        {row.status==="matched" ? <span className="pi-static">Library</span> :
          <button type="button" className="pi-use" aria-pressed={active}
            onClick={()=>patch({target:item.id,selected:true})}>
            {active ? <><Check/> Selected</> : "Use existing"}
          </button>}
      </div>;
    })}
    {row.status==="review" &&
      <button type="button" className="pi-as-custom" aria-pressed={row.selected && row.target==="custom"}
        onClick={()=>patch({target:"custom",selected:true})}>
        {row.selected && row.target==="custom" ? <Check/> : <Plus/>} Add as custom
      </button>}
    {row.target==="custom" && <div className="pi-fields">
      <label>Song title
        <input placeholder="Song title" maxLength={500} value={row.name} required
          onChange={e=>patch({name:e.target.value,selected:true})}/>
      </label>
      <label>Talent
        <span className="pi-select">
          <select aria-label="Talent" value={row.owner} required onChange={e=>patch({owner:e.target.value,selected:true})}>
            <option value="">Choose talent</option>
            {talents.map(t=><option key={t.id} value={t.id}>{t.displayName}</option>)}
          </select>
          <ChevronDown/>
        </span>
      </label>
      <label>Type
        <span className="pi-select">
          <select aria-label="Song type" value={row.topic} onChange={e=>patch({topic:e.target.value as HololiveMusicTopic,selected:true})}>
            <option value="Original_Song">Original</option><option value="Music_Cover">Cover</option>
          </select>
          <ChevronDown/>
        </span>
      </label>
    </div>}
  </div>;
}

function Entry({row, open, talents, toggle, patch}: {
  row: Row; open: boolean; talents: HololiveIdol[]; toggle: () => void; patch: (update:Partial<Row>)=>void;
}) {
  const skip = row.status==="skipped";
  const chosen = row.candidates.find(item=>item.id===row.target);
  const canExpand = !skip && (row.status!=="matched" || chosen?.id!==row.id);
  const pending = row.selected && !ready(row);
  const action = row.selected && row.status==="review" && chosen ? "Existing"
    : row.selected && row.target==="custom" ? !row.name.trim() ? "Add title" : !row.owner ? "Choose talent" : "Custom"
    : row.reason;
  function select() {
    if (!open && !row.selected && row.status!=="matched") toggle();
    patch({selected:!row.selected});
  }
  return <div className="pi-entry" data-open={open} data-state={row.status} data-pending={pending} data-resolved={row.selected && !pending}>
    <div className="pi-row" onClick={event=>{
      if (skip || (event.target as HTMLElement).closest("a,button,input")) return;
      if (canExpand) toggle(); else select();
    }}>
      <input type="checkbox" aria-label={"Select " + row.title} disabled={skip} checked={row.selected} onChange={select}/>
      <SongLink item={row}/>
      {chosen?.marker==="favorite" && <Heart aria-label="Favorited" fill="currentColor" className="pi-heart"/>}
      {canExpand ? <button className="pi-status" aria-expanded={open} onClick={toggle}>
        {action}<ChevronDown/></button> : <span className="pi-static">{action}</span>}
    </div>
    {open && <Options row={row} talents={talents} patch={patch}/>}
  </div>;
}

export function PlaylistImport({talents,playlists,destination,refresh,close}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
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
  const selectable = visible.filter(({row})=>row.status!=="skipped");
  const all = selectable.length>0 && selectable.every(({row})=>row.selected);
  const some = selectable.some(({row})=>row.selected);
  const review = !!scan && !confirm && !result && !busy;
  const stage = busy || (result ? "result" : confirm ? "destinations" : scan ? "review" : "input");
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

  // Keep focus in the active step when a request or a Back action replaces its controls.
  useLayoutEffect(()=>{
    const el = dialog.current!;
    const target = stage==="input" ? "textarea" : stage==="review" ? "nav [aria-pressed=true]"
      : stage==="destinations" ? ".pi-targets input" : stage==="result" ? "footer .primary" : "footer button:enabled";
    el.querySelector<HTMLElement>(target)?.focus({preventScroll:true});
    if (list.current) list.current.scrollTop=scrollTop.current;
  },[stage]);

  const openTarget = rows[expanded]?.target;
  useLayoutEffect(()=>{
    if (expanded<0) return;
    const entry=list.current?.querySelector(".pi-entry[data-open=true]");
    if (!entry || !list.current) return;
    const tooTall=entry.clientHeight > list.current.clientHeight - 16;
    entry.scrollIntoView({block:tooTall ? openTarget==="custom" ? "end" : "start" : "nearest"});
  },[expanded,openTarget]);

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
      scrollTop.current=0;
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
  function changePage(next:number, category=filter) {
    setFilter(category); setPage(next); setExpanded(-1);
  }
  function showIncomplete(index:number) {
    const position=visible.findIndex(item=>item.index===index);
    if (position===-1) setFilter("all");
    setPage(Math.floor((position===-1 ? index : position)/pageSize));
    setExpanded(index);
    requestAnimationFrame(()=>{
      const entry=list.current?.querySelector<HTMLElement>(".pi-entry[data-open=true]");
      entry?.scrollIntoView({block:"nearest"});
      (entry?.querySelector<HTMLElement>(":invalid:is(input,select)") ?? entry?.querySelector<HTMLElement>(".pi-use"))?.focus({preventScroll:true});
    });
  }
  function selectRows(items:typeof selectable, checked:boolean) {
    const indices=new Set(items.map(item=>item.index));
    setRows(current=>current.map((r,i)=> indices.has(i) ? {...r,selected:checked}:r));
    const unresolved=items.find(({row})=>!ready(row));
    if (checked && unresolved) showIncomplete(unresolved.index);
  }
  function back() {
    setError("");
    if (confirm) setConfirm(false);
    else {
      void api.invoke("hololive:playlist-import:cancel",{session:session.current});
      session.current=""; setScan(undefined); setRows([]);
    }
  }

  const heading = result ? undone?"Import undone":result.added?"Import complete":"No changes"
    : !scan?"Import from YouTube":confirm?"Add to":scan.title || "YouTube import";
  return <dialog ref={dialog} className={"pi-dialog"+(review?" pi-review":"")} data-short={rows.length<=4} aria-label="Import from YouTube"
    onCancel={e=>{e.preventDefault();dismiss();}} onKeyDown={e=>e.stopPropagation()}>
    <header><ListVideo/><h2>{heading}</h2>
      <button aria-label="Close import" disabled={busy==="undo"} onClick={dismiss}><X/></button>
    </header>
    {busy ? <div className="pi-busy" role="status">
      <div>{progress?.label || (busy==="scan"?"Reading YouTube":busy==="save"?"Preparing import":"Undoing import")}
        {!!progress?.total && <span>{progress.done} / {progress.total}</span>}</div>
      <progress max={progress?.total || 1} value={progress?.total ? progress.done : undefined}/>
    </div> : result ? <div className="pi-summary">
      {undone ? "Your library has been restored." : <>
        <strong>{result.added} added</strong><span>{result.custom} custom</span>
        <span>{result.favorites} favorited</span><span>{result.skipped} skipped</span>
        {result.failed.length>0 && <details><summary>Couldn’t verify {result.failed.length}</summary>
          {result.failed.map((title,i)=><div key={i}>{title}</div>)}</details>}
      </>}
    </div> : !scan ?
      <div className="pi-input"><textarea aria-label="YouTube links" rows={4} spellCheck={false} maxLength={1000000}
        placeholder="Paste a public or unlisted playlist URL, or video links" value={input} onChange={e=>{setInput(e.target.value);setError("");}}
        onKeyDown={e=>{if (e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void read();}}}/></div>
    : !confirm ? <>
      <nav aria-label="Import filters">{categories.map((key,i)=>
        <button key={key} aria-pressed={filter===key} onClick={()=>{if(key!==filter)changePage(0,key);}}
          onKeyDown={event=>{
            if (event.key!=="ArrowRight" && event.key!=="ArrowLeft") return;
            event.preventDefault();
            const next=(i+(event.key==="ArrowRight"?1:-1)+categories.length)%categories.length;
            changePage(0,categories[next]);
            event.currentTarget.parentElement?.querySelectorAll("button")[next].focus();
          }}>
          {filters[key]} <span>{key==="all"?rows.length:rows.filter(r=>r.status===key).length}</span>
        </button>)}</nav>
      {(selectable.length>0 || pages>1) && <div className="pi-tools">
        {selectable.length>0 && <label><input type="checkbox" checked={all} onChange={()=>selectRows(selectable,!all)}
          ref={node=>{if(node)node.indeterminate=!all && some;}}/>
          Select all</label>}
        {filter==="all" && rows.some(r=>r.status==="matched") && selectable.some(({row})=>row.status!=="matched") &&
          <button onClick={()=>setRows(rows.map(r=>({...r,selected:r.status==="matched"})))}>Matched only</button>}
        {filter==="all" && rows.some(r=>r.status==="new") &&
          <button onClick={()=>selectRows(selectable.filter(({row})=>row.status==="new"),true)}>Include new</button>}
        {some && !all && <button onClick={()=>selectRows(selectable,false)}>Clear</button>}
        {pages>1 && <div><button disabled={!page} aria-label="Previous import page" onClick={()=>changePage(page-1)}><ChevronLeft/></button>
          <span aria-live="polite">{page+1} / {pages}</span>
          <button disabled={page+1>=pages} aria-label="Next import page" onClick={()=>changePage(page+1)}><ChevronRight/></button></div>}
      </div>}
      <div ref={list} className="pi-list" key={filter+page} onKeyDown={event=>{
        if (!(event.target instanceof HTMLInputElement) || event.target.type!=="checkbox") return;
        if (event.key!=="ArrowDown" && event.key!=="ArrowUp") return;
        event.preventDefault();
        const checks=Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>(".pi-row input:enabled"));
        checks[checks.indexOf(event.target)+(event.key==="ArrowDown"?1:-1)]?.focus();
      }}>
        {!visible.length && <p>No songs here</p>}
        {visible.slice(page*pageSize,(page+1)*pageSize).map(({row,index})=>
          <Entry key={index} row={row} open={expanded===index} talents={sortedTalents}
            toggle={()=>setExpanded(expanded===index?-1:index)} patch={update=>patch(index,update)}/>)}
      </div>
    </> : <div className="pi-targets">
      <label><input type="checkbox" checked={create} onChange={e=>setCreate(e.target.checked)}/><ListPlus/>New playlist</label>
      {create && <div className="pi-name"><input aria-label="New playlist name" placeholder="Playlist name" value={name}
        maxLength={120} onChange={e=>{setName(e.target.value);setError("");}}/></div>}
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
      <><button className="pi-back" onClick={back}><ChevronLeft/>Back</button>
        <span aria-live="polite">{distinct.size+pending.length} selected{custom>0 && " · "+custom+" custom"}</span>
        {pending.length>0 && <button className="pi-pending"
          onClick={()=>showIncomplete(rows.indexOf(pending[0]))}>{pending.length} incomplete<ChevronRight/></button>}
        {confirm ? <button className="hs-text primary" disabled={!readyToSave} onClick={save}>Import</button>
          : <button className="hs-text primary" disabled={!distinct.size || !!pending.length} onClick={()=>{scrollTop.current=list.current?.scrollTop ?? 0;setConfirm(true);}}>Continue</button>}</>}
    </footer>
  </dialog>;
}
