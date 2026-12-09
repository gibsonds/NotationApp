"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {readAudio,readEventLog,type RehearsalEvent,type RehearsalSession} from "@/lib/rehearsal-recording";
import {estimatePulse,MAX_TEMPO_SECONDS,rehearsalTimeline,reviewTime,type ReviewNote} from "@/lib/rehearsal-review";

const action="min-h-11 rounded-md px-2 text-sm font-medium text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500";
const categories: ReviewNote["category"][]=["Change","Work on","App feedback"];
export default function RehearsalReview({session,close}:{session:RehearsalSession;close:()=>void}) {
  const audio=useRef<HTMLAudioElement>(null), boundary=useRef<number|null>(null), title=useRef<HTMLHeadingElement>(null);
  const [src,setSrc]=useState(""), [events,setEvents]=useState<RehearsalEvent[]>([]);
  const [problem,setProblem]=useState(""), [duration,setDuration]=useState(0);
  const [loadedAudio,setLoadedAudio]=useState<Blob|null>(null);
  const [busy,setBusy]=useState(false), [pulse,setPulse]=useState<Record<number,string>>({});
  const [notes,setNotes]=useState<ReviewNote[]>([]), [draft,setDraft]=useState("");
  const [category,setCategory]=useState<ReviewNote["category"]>("Work on");
  const noteKey="notationapp-rehearsal-review:"+session.owner+":"+session.id;
  const loadId=useRef(0);
  useEffect(()=>{
    let active=true, url="";
    const generation=++loadId.current;
    setSrc("");setEvents([]);setDuration(0);setLoadedAudio(null);setProblem("");setPulse({});setBusy(false);setNotes([]);
    try {
      const raw:unknown=JSON.parse(localStorage.getItem(noteKey)??"[]");
      if(Array.isArray(raw)) setNotes(raw.filter((n):n is ReviewNote=>n && Number.isFinite(n.atMs) && categories.includes(n.category) && typeof n.text==="string").slice(0,150));
    } catch { /* Missing or invalid local notes should not block audio. */ }
    void readEventLog(session.owner,session.id).then(b=>b.text()).then(json=>{
      if(active&&loadId.current===generation){const log=JSON.parse(json);setEvents(Array.isArray(log.events)?log.events:[]);}
    }).catch(()=>{if(active)setProblem("The chart activity log couldn’t be read.");});
    void readAudio(session.owner,session.id).then(b=>{
      if(!active||loadId.current!==generation)return;
      url=URL.createObjectURL(b);setSrc(url);setLoadedAudio(b);
    }).catch(()=>{if(active)setProblem("No playable audio is available on this device.");});
    title.current?.focus();
    return()=>{active=false;loadId.current++;if(url)URL.revokeObjectURL(url);};
  },[session.owner,session.id,noteKey]);
  const stop=events.filter(e=>e.kind==="stop").at(-1)?.elapsedMs;
  const total=duration>0?duration*1000:stop??Math.max(0,(session.endedAt??session.startedAt)-session.startedAt);
  const timeline=useMemo(()=>rehearsalTimeline(events,total),[events,total]);
  const play=(from:number,to?:number)=>{
    const a=audio.current;if(!a || a.readyState===0)return;
    a.currentTime=Math.max(0,Math.min((duration||total/1000),from/1000));boundary.current=to===undefined?null:to/1000;
    void a.play().catch(()=>setProblem("This recording couldn’t be played in this browser."));
  };
  const add=()=>{
    const value=draft.trim();if(!value||notes.length>=150)return;
    const atMs=Math.round((audio.current?.currentTime??0)*1000);
    const next=[...notes,{atMs,category,text:value}];
    try {localStorage.setItem(noteKey,JSON.stringify(next));}catch{setProblem("Device storage is full. This note is not saved.");return;}
    setNotes(next);setDraft("");
  };
  const analyse=async()=>{
    if(!loadedAudio||busy||!duration||duration>MAX_TEMPO_SECONDS||loadedAudio.size>24*1024*1024)return;
    const generation=loadId.current;
    setBusy(true);
    try{
      // Local only. Downsample prior to analysis; never send audio to a service.
      const ctx=new OfflineAudioContext(1,1,11025);
      const decoded=await ctx.decodeAudioData(await loadedAudio.arrayBuffer());
      const samples=decoded.getChannelData(0);
      const values:Record<number,string>={};
      for(const s of timeline.spans.filter(span=>!span.setlist)) {
        const reps:string[]=[];
        for(let start=s.startMs/1000;start+10<=s.endMs/1000;start+=18) {
          const end=Math.min(s.endMs/1000,start+18);
          const p=estimatePulse(samples,decoded.sampleRate,start,end);
          if(p) reps.push(reviewTime(start*1000)+" "+p.bpm+(p.alternate?"/"+p.alternate:"")+" BPM");
        }
        values[s.startMs]=reps.join(" · ")||"No reliable pulse detected";
      }
      if(generation===loadId.current)setPulse(values);
    }catch{if(generation===loadId.current)setProblem("The audio couldn’t be decoded for tempo. Playback may still work.");}
    finally{if(generation===loadId.current)setBusy(false);}
  };
  return <div className="space-y-3 border-t pt-3" onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();close();}}}>
    <div className="flex items-center justify-between gap-2"><h3 ref={title} tabIndex={-1} className="font-semibold">Rehearsal report</h3><button className={action} onClick={close}>Back to recordings</button></div>
    <p className="text-sm text-gray-600">{reviewTime(total)} recorded. Chart times are based on what was open, not proof of what was played.</p>
    {problem&&<p role="alert" className="text-sm text-amber-800">{problem}</p>}
    {src&&<audio ref={audio} controls preload="metadata" src={src} className="w-full" onLoadedMetadata={e=>{if(Number.isFinite(e.currentTarget.duration))setDuration(e.currentTarget.duration);}} onDurationChange={e=>{if(Number.isFinite(e.currentTarget.duration))setDuration(e.currentTarget.duration);}} onTimeUpdate={e=>{if(boundary.current!==null&&e.currentTarget.currentTime>=boundary.current){e.currentTarget.pause();boundary.current=null;}}} onError={()=>setProblem("This recording couldn’t be played in this browser.")}/>}
    <h4 className="font-medium">Songs and time on chart</h4>
    {!timeline.songs.length&&<p className="text-sm text-gray-600">No chart switches were recorded.</p>}
    {timeline.songs.map((s,i)=><div key={i} className="rounded-lg border p-2"><p className="text-sm font-medium">{s.title} · {reviewTime(s.ms)}</p>
      {s.spans.map(span=><div key={span.startMs}>
        <button className={action} disabled={!src} onClick={()=>play(span.startMs,span.endMs)}>▶ {reviewTime(span.startMs)}–{reviewTime(span.endMs)}</button>
        {pulse[span.startMs]&&<p className="text-xs text-gray-700">{pulse[span.startMs]}</p>}
      </div>)}</div>)}
    <div><h4 className="font-medium">Observed tempo</h4>
      <button disabled={!src||!duration||!timeline.songs.length||busy||duration>MAX_TEMPO_SECONDS||(loadedAudio?.size??0)>24*1024*1024} onClick={()=>void analyse()} className={action+" disabled:opacity-40"}>{busy?"Estimating…":"Estimate tempo on this device"}</button>
      <p className="text-xs text-gray-600">{duration>MAX_TEMPO_SECONDS||(loadedAudio?.size??0)>24*1024*1024?"Local tempo estimates are limited to takes up to 12 minutes and 24 MiB.": "Estimates show where a steady pulse was found; a second number means the beat subdivision is ambiguous."}</p>
    </div>
    <div><h4 className="font-medium">Marked spots</h4>{timeline.markers.length?timeline.markers.map(m=><button className={action} key={m.seq} disabled={!src} onClick={()=>play(m.elapsedMs-4000,m.elapsedMs+10000)}>▶ {reviewTime(m.elapsedMs)} {m.title??"Marked spot"}{m.sectionLabel?" · "+m.sectionLabel:""}</button>):<p className="text-sm text-gray-600">No spots marked in this take.</p>}</div>
    <div><h4 className="font-medium">Observed changes, spots to work on, and app feedback</h4>
      {notes.length?notes.map((n,i)=><div key={i} className="text-sm"><button className={action} disabled={!src} onClick={()=>play(n.atMs-3000,n.atMs+9000)}>▶ {reviewTime(n.atMs)}</button><strong>{n.category}: </strong>{n.text}</div>):<p className="text-sm text-gray-600">No findings added. Lyrics and chords haven’t been compared automatically.</p>}
      <form className="mt-2 space-y-2" onSubmit={e=>{e.preventDefault();add();}}>
        <label className="text-sm">Note type <select value={category} className="min-h-11 border rounded-md" onChange={e=>setCategory(e.target.value as ReviewNote["category"])}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
        <label className="block text-sm">Note at playback position<textarea value={draft} className="block w-full rounded-md border p-2" onChange={e=>setDraft(e.target.value)} maxLength={500}/></label>
        <button disabled={!draft.trim()||notes.length>=150} className={action+" border disabled:opacity-40"}>Save timestamped note</button>
        <p className="text-xs text-gray-600">Notes stay on this device. Nothing changes in your charts.</p>
      </form>
    </div>
  </div>;
}
