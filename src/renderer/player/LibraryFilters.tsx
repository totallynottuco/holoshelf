import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import type { HololiveMusicMarker, HololiveMusicTopic } from "../../shared/contracts";
import type { HololiveMusicLibraryCollabScope, HololiveMusicLibraryRating, HololiveMusicLibrarySort } from "../../shared/ipc";
import type { playerTalents } from "./playerRoster";
import { MusicMarkerIcon } from "../components/HololiveMusicMarker";
import "./LibraryFilters.css";

const topics = { all: "All", Original_Song: "Originals", Music_Cover: "Covers" };
const scopes = { all: "All", solo: "Solo", group: "Group" };
const ratings = { all: "All", favorite: "Favorite", like: "Liked", neutral: "Neutral", dislike: "Disliked", unrated: "Unrated" };
const sorts = { newest: "Newest", oldest: "Oldest", views_desc: "Most views", views_asc: "Least views" };
export interface LibraryFilters {
  topicId: HololiveMusicTopic | "all";
  marker: HololiveMusicLibraryRating | "all";
  collabScope: HololiveMusicLibraryCollabScope;
  sort: HololiveMusicLibrarySort;
  talentIds: string[];
}
export const defaults: LibraryFilters = {topicId:"all", marker:"all", collabScope:"all", sort:"newest", talentIds:[]};

type Talent = ReturnType<typeof playerTalents>[number];
type Props = { value: LibraryFilters; members: Talent[]; change: (value:LibraryFilters)=>void };

function Portrait({talent}: {talent:Talent}) {
  return <span className="lf-portrait" aria-hidden="true">
    {talent.name.split(/\s+/).slice(0,2).map(word=>word[0]).join("")}
    {talent.avatar && <img alt="" src={talent.avatar} loading="lazy" draggable={false}
      onError={event=>{event.currentTarget.hidden=true;}}/>}
  </span>;
}

function Options<K extends string>({label, options, selected, choose}:{
  label:string; options:Record<K,string>; selected:K; choose:(v:K)=>void;
}) {
  return <div className="lf-row" role="group" aria-label={label}>
    <span>{label}</span>
    <div>
      {(Object.keys(options) as K[]).map(key=><button type="button" key={key}
        aria-pressed={key===selected} onClick={()=>choose(key)} data-rating={label==="Rating" ? key : undefined}>
        {label==="Rating" && key!=="all" && key!=="unrated" &&
          <MusicMarkerIcon marker={key as HololiveMusicMarker}/>}
        {options[key]}
      </button>)}
    </div>
  </div>;
}

export function FilterChips({value, members, change}:Props) {
  const selected=members.filter(t=>value.talentIds.includes(t.id));
  const chips = [
    selected.length ? {name:selected.length===1 ? selected[0].name : selected.length+" members", reset:{talentIds:[]}} : null,
    value.marker!=="all" ? {name:ratings[value.marker], reset:{marker:defaults.marker}} : null,
    value.topicId!=="all" ? {name:topics[value.topicId], reset:{topicId:defaults.topicId}} : null,
    value.collabScope!=="all" ? {name:scopes[value.collabScope], reset:{collabScope:defaults.collabScope}} : null,
    value.sort!=="newest" ? {name:sorts[value.sort], reset:{sort:defaults.sort}} : null
  ];
  return <div className="hs-chips">{chips.map((chip,i)=>chip &&
    <button key={i} type="button" aria-label={"Remove "+chip.name} onClick={()=>change({...value,...chip.reset})}>
      {i===0 && <Portrait talent={selected[0]}/>}
      <span>{chip.name}</span><X/>
    </button>)}</div>;
}

export function FilterPanel({value, members, change, close, count, loading}:Props & {
  close:()=>void; count:number; loading:boolean;
}) {
  const panel=useRef<HTMLDivElement>(null);
  const grid=useRef<HTMLDivElement>(null);
  const [branch,setBranch]=useState("All");
  const [search,setSearch]=useState("");
  const groups=useMemo(()=>["All",...new Set(members.map(t=>t.branch))],[members]);
  const find=search.trim().toLowerCase();
  const visible=members.filter(t=>(branch==="All" || t.branch===branch) &&
    (t.name+" "+t.generation+" "+t.id).toLowerCase().includes(find));
  const selected=value.talentIds;

  function toggle(id:string) {
    change({...value,talentIds:selected.includes(id)?selected.filter(member=>member!==id):[...selected,id]});
  }

  useLayoutEffect(()=>{
    const el=panel.current!;
    const anchor=el.parentElement!;
    const list=grid.current!;
    el.showPopover();
    const position=()=>{
      const rect=anchor.getBoundingClientRect();
      const right=Math.min(window.innerWidth-el.offsetWidth-12, window.innerWidth-rect.right);
      el.style.right=Math.max(12,right)+"px";
      const controlsHeight=el.scrollHeight-list.offsetHeight+el.offsetHeight-el.clientHeight;
      // Fit whole rows on opening without snapping the user's scroll position.
      const style=getComputedStyle(list);
      const rowHeight=parseFloat(style.minHeight);
      const gap=parseFloat(style.rowGap);
      const top=Math.max(12, Math.min(rect.bottom+6, window.innerHeight-controlsHeight-rowHeight-14));
      el.style.top=top+"px";
      const height=window.innerHeight-top-14;
      el.style.maxHeight=height+"px";
      const rows=Math.min(4,Math.max(1,Math.floor((height-controlsHeight+gap)/(rowHeight+gap))));
      el.style.setProperty("--lf-roster-height",(rows*(rowHeight+gap)-gap)+"px");
    };
    position();
    window.addEventListener("resize",position);
    return ()=>{window.removeEventListener("resize",position); if(el.matches(":popover-open"))el.hidePopover();};
  },[]);
  useLayoutEffect(()=>{
    const list=grid.current!;
    const first=list.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!first || search) {
      list.scrollTop = 0;
      return;
    }
    const stride = first.offsetHeight + parseFloat(getComputedStyle(list).rowGap);
    const rowsAbove = Math.floor((list.clientHeight - first.offsetHeight) / (2 * stride));
    list.scrollTop = first.offsetTop - rowsAbove * stride;
  },[branch,search]);

  return <div ref={panel} popover="manual" className="lf-panel" role="dialog" aria-label="Library filters">
    <div className="lf-heading">
      <SlidersHorizontal/><strong>Filters</strong>
      <span aria-live="polite">{loading?"…":count.toLocaleString()+" "+(count===1?"song":"songs")}</span>
      <button type="button" onClick={()=>{change(defaults);setSearch("");setBranch("All");}}><RotateCcw/>Reset</button>
      <button type="button" aria-label="Close filters" onClick={close}><X/></button>
    </div>
    <div className="lf-options">
      <Options label="Rating" options={ratings} selected={value.marker} choose={marker=>change({...value,marker})}/>
      <Options label="Type" options={topics} selected={value.topicId} choose={topicId=>change({...value,topicId})}/>
      <Options label="Vocals" options={scopes} selected={value.collabScope} choose={collabScope=>change({...value,collabScope})}/>
      <Options label="Sort" options={sorts} selected={value.sort} choose={sort=>change({...value,sort})}/>
    </div>
    <div className="lf-members">
      <div className="lf-picker">
        <strong>Members</strong>
        {!!selected.length && <button type="button" className="lf-clear" aria-label="Clear members"
          onClick={()=>change({...value,talentIds:[]})}>{selected.length}<X/></button>}
        <label><Search/><input aria-label="Search members" placeholder="Name or generation" type="search" value={search}
          onChange={e=>{setSearch(e.target.value);setBranch("All");}}
          onKeyDown={e=>{
            if(e.key==="Enter" && visible.length && !e.nativeEvent.isComposing){e.preventDefault();toggle(visible[0].id);}
            if(e.key==="ArrowDown"){e.preventDefault();grid.current?.querySelector("button")?.focus();}
          }}/></label>
      </div>
      <div className="lf-branches" role="group" aria-label="Browse members">
        {groups.map(group=><button key={group} type="button" aria-pressed={branch===group}
          onClick={()=>{setBranch(group);setSearch("");}}>{group}</button>)}
      </div>
      <div className="lf-grid" ref={grid} role="group" aria-label="Members">
        {visible.map(member=><button type="button" key={member.id} aria-label={member.name} aria-pressed={selected.includes(member.id)}
          onClick={()=>toggle(member.id)}>
          <Portrait talent={member}/><span>{member.name}</span>{selected.includes(member.id)&&<Check/>}
        </button>)}
        {!visible.length && <span>No members found</span>}
      </div>
    </div>
  </div>;
}
