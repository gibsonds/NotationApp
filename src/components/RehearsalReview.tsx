"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {readAudio,readEventLog,type RehearsalEvent,type RehearsalSession} from "@/lib/rehearsal-recording";
import RehearsalWaveform from "@/components/RehearsalWaveform";
import RehearsalHistory from "@/components/RehearsalHistory";
import {requestRehearsalChartJump} from "@/lib/rehearsal-chart-jump";
import {confirmedPlays,confirmedSongs,estimatePulse,MAX_TEMPO_SECONDS,rehearsalSectionAt,rehearsalTimeline,reviewTime,type ConfirmedPlay,type ReviewNote} from "@/lib/rehearsal-review";

import type {PlannedRehearsal} from "@/lib/rehearsal-plan";
import {captureChannelText,captureDurationMismatch,type CaptureHealth} from "@/lib/rehearsal-capture-health";
import type {RehearsalPeaks} from "@/lib/rehearsal-peaks";
import type {CombinedReview} from "@/lib/rehearsal-combined";
import {loadCombinedAudio,loadTakeAudio,loadSyncedRehearsalLog} from "@/lib/rehearsal-cloud";

const action="min-h-11 rounded-md px-2 text-sm font-medium text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500";
const categories: ReviewNote["category"][]=["Change","Work on","App feedback","Spoken comment"];
interface ReviewProps {
  session:RehearsalSession;
  initialMs:number;
  combined?:CombinedReview;
  processing?:RehearsalSession["processing"];
  draft?:ReactNode;
  takeNavigation?:ReactNode;
  sharing?:(durationMs:number,peaks:RehearsalPeaks|undefined)=>ReactNode;
  onRemoveLocal?:()=>Promise<void>;
  close:()=>void;
  onOpen:(session:RehearsalSession,atMs:number)=>void;
  onJump:(atMs:number)=>void;
}
export default function RehearsalReview({session,initialMs,combined,processing,draft:privateDraft,takeNavigation,sharing,onRemoveLocal,close,onOpen,onJump}:ReviewProps) {
  const audio=useRef<HTMLAudioElement>(null), boundary=useRef<number|null>(null), title=useRef<HTMLHeadingElement>(null);
  const page=useRef<HTMLDialogElement>(null), positioned=useRef(false);
  const [time,setTime]=useState(initialMs/1000), [historyIndex,setHistoryIndex]=useState(0);
  useEffect(()=>{
    const d=page.current;
    if(d&&!d.open)d.showModal();
    title.current?.focus();
    return()=>{if(d?.open)d.close();};
  },[]);
  const [src,setSrc]=useState(""), [events,setEvents]=useState<RehearsalEvent[]>([]);
  const [problem,setProblem]=useState(""), [duration,setDuration]=useState(0);
  const [syncedPeaks,setSyncedPeaks]=useState<RehearsalPeaks>();
  const [syncedHealth,setSyncedHealth]=useState<CaptureHealth>();
  const [syncedInterrupted,setSyncedInterrupted]=useState(false);
  const captureHealth=session.captureHealth??syncedHealth;
  const [syncedPlan,setSyncedPlan]=useState<PlannedRehearsal>();
  const plannedSet=session.plannedSet??syncedPlan;
  const [loadedAudio,setLoadedAudio]=useState<Blob|null>(null);
  const [busy,setBusy]=useState(false), [pulse,setPulse]=useState<Record<number,string>>({});
  const [notes,setNotes]=useState<ReviewNote[]>([]), [draft,setDraft]=useState("");
  const [played,setPlayed]=useState<{key:string; rows:ConfirmedPlay[]}|null>(null);
  const [playStart,setPlayStart]=useState<number|null>(null), [playTitle,setPlayTitle]=useState("");
  const [selectedSpan,setSelectedSpan]=useState<ConfirmedPlay|null>(null);
  const [category,setCategory]=useState<ReviewNote["category"]>("Work on");
  const noteKey="notationapp-rehearsal-review:"+session.owner+":"+session.id;
  const playedKey=noteKey+":confirmed";
  const loadId=useRef(0), remoteAbort=useRef<AbortController|null>(null), remoteUrl=useRef("");
  const [loadingCombined,setLoadingCombined]=useState(false);
  const [backupUrl,setBackupUrl]=useState(""),[backupPlayed,setBackupPlayed]=useState(false);
  const [removing,setRemoving]=useState(false),[loadingBackup,setLoadingBackup]=useState(false);
  const backupAbort=useRef<AbortController|null>(null);
  const backupObject=useRef<{url:string;audio:Blob}|null>(null);
  useEffect(()=>()=>{backupAbort.current?.abort();if(backupObject.current)URL.revokeObjectURL(backupObject.current.url);},[]);
  const fetchTakeBackup=async()=>{
    if(loadingBackup||removing)return;
    backupAbort.current?.abort();
    const abort=new AbortController();
    backupAbort.current=abort;
    setBackupPlayed(false);setBackupUrl("");setProblem("");setLoadingBackup(true);
    try {
      const blob=await loadTakeAudio(session,AbortSignal.any([abort.signal,AbortSignal.timeout(240000)]));
      if(abort.signal.aborted)return;
      if(backupObject.current)URL.revokeObjectURL(backupObject.current.url);
      const url=URL.createObjectURL(blob);
      backupObject.current={url,audio:blob};
      if(session.localAudioRemoved){
        positioned.current=false;
        setLoadedAudio(blob);setSrc(url);
      }else setBackupUrl(url);
    }catch{if(!abort.signal.aborted)setProblem("Couldn’t load the private backup. The local copy is unchanged.");}
    finally{if(!abort.signal.aborted)setLoadingBackup(false);}
  };
  useEffect(()=>()=>{remoteAbort.current?.abort();if(remoteUrl.current)URL.revokeObjectURL(remoteUrl.current);},[]);
  const fetchCombined=async()=>{
    if(loadingCombined||!combined)return;
    const abort=new AbortController();
    remoteAbort.current=abort;
    setProblem("");setLoadingCombined(true);
    try {
      const b=await loadCombinedAudio(session.owner,session.id,AbortSignal.any([abort.signal,AbortSignal.timeout(240000)]));
      if(abort.signal.aborted)return;
      if(remoteUrl.current)URL.revokeObjectURL(remoteUrl.current);
      remoteUrl.current=URL.createObjectURL(b);
      setLoadedAudio(b);setSrc(remoteUrl.current);
    }catch{if(!abort.signal.aborted)setProblem("Couldn’t load the private audio. Check your connection and try again.");}
    finally{if(!abort.signal.aborted)setLoadingCombined(false);}
  };
  useEffect(()=>{
    let active=true, url="";
    const generation=++loadId.current;
    queueMicrotask(()=>{
    if(!active)return;
    try {
      const raw:unknown=JSON.parse(localStorage.getItem(noteKey)??"[]");
      if(Array.isArray(raw)) setNotes(raw.filter((n):n is ReviewNote=>n && Number.isFinite(n.atMs) && categories.includes(n.category) && typeof n.text==="string").slice(0,150));
    } catch { /* Missing or invalid local notes should not block audio. */ }
    try {
      setPlayed({key:playedKey,rows:confirmedPlays(JSON.parse(localStorage.getItem(playedKey)??"[]"),86_400_000)});
    } catch { setPlayed({key:playedKey,rows:[]}); }
    });
    if(combined)return()=>{active=false;loadId.current++;};
    const logAbort=new AbortController();
    if(session.syncedEventsBytes){
      void loadSyncedRehearsalLog(session,AbortSignal.any([logAbort.signal,AbortSignal.timeout(25000)]))
        .then(log=>{if(active){setEvents(log.events);setSyncedPeaks(log.waveformPeaks);setSyncedPlan(log.plannedSet);setSyncedHealth(log.captureHealth);setSyncedInterrupted(!!log.interrupted);}})
        .catch(()=>{if(active)setProblem("The private activity log couldn’t be loaded. Audio is still available.");});
    }else void readEventLog(session.owner,session.id).then(b=>b.text()).then(json=>{
      if(active&&loadId.current===generation){const log=JSON.parse(json);setEvents(Array.isArray(log.events)?log.events:[]);}
    }).catch(()=>{if(active)setProblem("The chart activity log couldn’t be read.");});
    if(!session.localAudioRemoved)void readAudio(session.owner,session.id).then(b=>{
      if(!active||loadId.current!==generation)return;
      url=URL.createObjectURL(b);setSrc(url);setLoadedAudio(b);
    }).catch(()=>{if(active)setProblem("No playable audio is available on this device.");});
    return()=>{active=false;logAbort.abort();loadId.current++;if(url)URL.revokeObjectURL(url);};
  },[session, noteKey,playedKey,combined]);
  const activity=combined?.events??events;
  const stop=activity.filter(e=>e.kind==="stop").at(-1)?.elapsedMs;
  const copy=processing?.status==="ready"?processing:undefined;
  const measured=copy?.waveform.audioDurationMs;
  const clock=copy?.activityMs??stop;
  const mismatch=!combined&&clock!==undefined&&captureDurationMismatch(clock,measured??duration*1000);
  const total=measured!==undefined?Math.min(measured,duration>0?duration*1000:measured):
    duration>0?duration*1000:combined?.durationMs??stop??Math.max(0,(session.endedAt??session.startedAt)-session.startedAt);
  const timeline=useMemo(()=>rehearsalTimeline(measured?activity.filter(row=>row.elapsedMs<total):activity,total),[activity,total,measured]);
  const personalPlays=useMemo(()=>confirmedPlays(played?.key===playedKey?played.rows:[],total),[played,playedKey,total]);
  const playedSongs=useMemo(()=>confirmedSongs([...confirmedPlays(combined?.played,total),...personalPlays]),[combined,personalPlays,total]);
  const spoken=combined?.findings.filter(n=>n.category==="Spoken comment")??[];
  const historySong=timeline.songs[historyIndex]?.spans[0];
  const timeMs=Math.round(time*1000);
  const outsideAtPlayhead=timeline.outsideCharts.some(s=>timeMs>=s.startMs&&timeMs<s.endMs);
  const activeChart=timeline.spans.find(s=>!s.setlist&&timeMs>=s.startMs&&timeMs<s.endMs);
  const cue=activeChart?rehearsalSectionAt(activity,activeChart,timeMs):undefined;
  const updateDuration=(el:HTMLAudioElement)=>{
    if(Number.isFinite(el.duration))setDuration(el.duration);
    if(!positioned.current&&el.readyState>0){
      positioned.current=true;
      if(initialMs>0){
        el.currentTime=Math.min(initialMs/1000,Number.isFinite(el.duration)?el.duration:total/1000,(measured??Infinity)/1000);
        setTime(el.currentTime);
      }
    }
  };
  const seek=(seconds:number)=>{
    const a=audio.current;if(!a||a.readyState===0)return;
    boundary.current=null;
    a.currentTime=Math.max(0,Math.min(total/1000,seconds));
    setTime(a.currentTime);
  };
  const play=(from:number,to?:number)=>{
    const a=audio.current;if(!a || a.readyState===0)return;
    a.currentTime=Math.max(0,Math.min(total,from)/1000);boundary.current=to===undefined?null:Math.min(total,to)/1000;
    setTime(a.currentTime);
    void a.play().catch(()=>setProblem("This recording couldn’t be played in this browser."));
  };
  const savePlayed=()=>{
    const endMs=Math.min(Math.floor(total),Math.round((audio.current?.currentTime??0)*1000));
    if(playStart===null || endMs<=playStart || !playTitle.trim() || personalPlays.length>=150)return;
    const row={title:playTitle.trim(),startMs:playStart,endMs};
    const next=[...personalPlays,row];
    try {localStorage.setItem(playedKey,JSON.stringify(next));}
    catch{setProblem("Device storage is full. This played section was not saved.");return;}
    setPlayed({key:playedKey,rows:next});setSelectedSpan(row);setPlayStart(null);setPlayTitle("");
  };
  const forgetPlayed=(span:ConfirmedPlay)=>{
    if(!confirm("Remove this played section from the report? The recording is unchanged."))return;
    const next=personalPlays.filter(item=>item!==span);
    try {localStorage.setItem(playedKey,JSON.stringify(next));}
    catch{setProblem("The report change could not be saved.");return;}
    setPlayed({key:playedKey,rows:next});
    if(selectedSpan===span)setSelectedSpan(null);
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
  const jump=(addAnnotation:boolean)=>{
    if(!activeChart?.chartId)return;
    const at=timeMs;
    audio.current?.pause();
    const result=requestRehearsalChartJump({chartId:activeChart.chartId,bookId:activeChart.bookId,
      sectionId:cue?.sectionId,sectionLabel:cue?.sectionLabel,elapsedMs:at,sessionId:session.id,owner:session.owner,addAnnotation});
    if(result.ok)onJump(at);
    else setProblem(result.message);
  };
  return <dialog ref={page} aria-labelledby="rehearsal-report-title"
    onPlayCapture={event=>{for(const el of event.currentTarget.querySelectorAll("audio"))if(el!==event.target)el.pause();}}
    onCancel={e=>{e.preventDefault();close();}}
    className="print-hide fixed inset-0 m-0 h-[100dvh] max-h-none w-screen max-w-none overflow-y-auto bg-slate-50 text-slate-950">
    <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-1 px-4 py-3 sm:px-8">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Rehearsals</p>
          <h1 id="rehearsal-report-title" ref={title} tabIndex={-1} className="text-2xl font-semibold tracking-tight">{combined?.title??"Rehearsal report"}</h1></div>
        <button className={action} onClick={close}>Back to recordings</button>
      </div>
    </header>
    <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-8">
      {takeNavigation}
      {!combined&&(session.state==="interrupted"||syncedInterrupted||mismatch||copy?.partial)&&<p role="alert" className="rounded-lg border border-amber-500 bg-amber-50 p-3 text-amber-950">
        <strong>Partial or interrupted recording.</strong> {mismatch?`Audio is ${reviewTime(total)}, while the rehearsal activity clock reached ${reviewTime(clock!)}. Activity timestamps beyond or across a capture gap are not verified listening positions.`:"Check the saved audio before relying on the activity timeline."} {captureHealth?.warning}
      </p>}
      {privateDraft}
      {!combined&&captureHealth&&<p className="text-xs text-slate-600">{captureChannelText(captureHealth.reportedChannels)} Last saved chunk received at rehearsal clock {reviewTime(captureHealth.lastCommittedMs??0)} (not measured duration). {captureHealth.channelWarning}</p>}
      {sharing?.(measured!==undefined?total:duration*1000,session.waveformPeaks??syncedPeaks)}
      <section aria-label="Songs played and spoken comments" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="font-semibold">Songs played</h2>
        {!playedSongs.length&&<p className="text-sm text-slate-600">No playing confirmed yet for this audio. While listening, mark the start and end of a song below. Open charts are listed separately.</p>}
        {playedSongs.map(song=><div className="rounded-lg border border-slate-200 px-3 py-2" key={song.title}>
          <p className="text-sm font-medium">{song.title} · {reviewTime(song.ms)} played</p>
          {song.spans.map((span,i)=><div key={i} className="flex flex-wrap items-center gap-2">
            <button className={action} disabled={!src} onClick={()=>play(span.startMs,span.endMs)}>▶ {reviewTime(span.startMs)}–{reviewTime(span.endMs)}</button>
            <button className={action} disabled={!src} aria-pressed={selectedSpan?.title===span.title&&selectedSpan?.startMs===span.startMs&&selectedSpan?.endMs===span.endMs} onClick={()=>{setSelectedSpan(span);seek(span.startMs/1000);}}>Scrub {song.title}</button>
            {personalPlays.includes(span)&&<button className={action+" text-slate-600"} onClick={()=>forgetPlayed(span)}>Remove playing mark</button>}
          </div>)}
          {selectedSpan&&selectedSpan.title.trim().toLocaleLowerCase()===song.title.toLocaleLowerCase()&&
            <RehearsalWaveform audio={loadedAudio} duration={total/1000} time={time} onSeek={seek} recordedPeaks={session.waveformPeaks??syncedPeaks} disabled={!src}
              range={{start:selectedSpan.startMs/1000,end:selectedSpan.endMs/1000,label:song.title}}/>}
        </div>)}
        <h3 className="border-t border-slate-100 pt-2 font-medium">Spoken comments</h3>
        {!spoken.length&&!notes.some(n=>n.category==="Spoken comment")&&<p className="text-sm text-slate-600">No spoken comments marked. Add a timestamped note using the Spoken comment type.</p>}
        {spoken.map((n,i)=><div key={i} className="text-sm"><button className={action} disabled={!src} onClick={()=>play(n.fromMs??n.atMs,n.toMs??n.atMs+12000)}>▶ {reviewTime(n.atMs)}</button>{n.text}</div>)}
        {notes.filter(n=>n.category==="Spoken comment").map((n,i)=><div key={"local"+i} className="text-sm"><button className={action} disabled={!src} onClick={()=>play(n.atMs,n.atMs+15000)}>▶ {reviewTime(n.atMs)}</button>{n.text}</div>)}
      </section>
      {plannedSet&&<section aria-label="Planned setlist" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="font-semibold">Planned setlist</h2>
        <p className="text-sm">{plannedSet.title}</p>
        <p className="text-sm text-slate-600">Saved when recording began. This is not a list of songs that were played.</p>
        <ol className="max-h-52 list-decimal overflow-y-auto pl-6 text-sm leading-relaxed">{plannedSet.songs.map((title,i)=><li key={i}>{title}</li>)}</ol>
      </section>}
      <section aria-label="Rehearsal playback" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="font-semibold">{new Date(session.startedAt).toLocaleString()}</h2>
          <p className="text-sm tabular-nums text-slate-600">{reviewTime(timeMs)} / {reviewTime(total)} {duration>0||measured?"audio": "rehearsal clock (audio duration unverified)"}</p>
        </div>
        {problem&&<p role="alert" className="text-sm text-amber-800">{problem}</p>}
        {combined&&<div className="flex flex-wrap items-center gap-2"><span className="text-sm text-slate-600">Two takes · Take B begins at {reviewTime(combined.joinMs)}. The time between takes is not included.</span>
          {src?<button className={action} onClick={()=>seek(combined.joinMs/1000)}>Jump to Take B</button>
            :<button className={action+" border"} disabled={loadingCombined} onClick={()=>void fetchCombined()}>{loadingCombined?"Loading private audio…":"Load audio ("+Math.round(combined.bytes/1e6)+" MB)"}</button>}</div>}
        {!combined&&session.cloud==="saved"&&<>
          <button className={action+" border"} disabled={loadingBackup||removing} onClick={()=>void fetchTakeBackup()}>{loadingBackup?"Loading private backup…":session.localAudioRemoved?"Load private backup":"Verify by playing the private backup"}</button>
          {loadingBackup&&<button className={action} onClick={()=>{backupAbort.current?.abort();setLoadingBackup(false);}}>Cancel backup playback load</button>}
          {!session.localAudioRemoved&&backupUrl&&<audio aria-label="Private backup audio" controls preload="metadata" src={backupUrl}
            onTimeUpdate={e=>{
              const el=e.currentTarget;
              if(Array.from({length:el.played.length},(_,i)=>el.played.end(i)-el.played.start(i)).some(seconds=>seconds>=0.5))setBackupPlayed(true);
            }}
            onError={()=>{setBackupPlayed(false);setProblem("The private backup couldn’t play. The local copy is unchanged.");}}/>}
          {!session.localAudioRemoved&&backupPlayed&&onRemoveLocal&&<button className={action} disabled={removing} onClick={async()=>{
            if(!confirm("Remove only the device audio? The private S3 backup and the report will remain."))return;
            setRemoving(true);
            try {
              await onRemoveLocal();
              positioned.current=true;
              setLoadedAudio(backupObject.current?.audio??null);setSrc(backupUrl);setBackupUrl("");setBackupPlayed(false);
            }catch(e){setProblem(e instanceof Error?e.message:"Couldn’t remove the device audio.");}
            finally{setRemoving(false);}
          }}>Remove audio from this device</button>}
        </>}
        <RehearsalWaveform audio={loadedAudio} duration={total/1000} time={time} onSeek={seek} recordedPeaks={session.waveformPeaks??syncedPeaks} disabled={!src}/>
        {src&&<audio aria-label="Rehearsal audio" ref={audio} controls preload="metadata" src={src} className="w-full"
          onLoadedMetadata={e=>updateDuration(e.currentTarget)} onDurationChange={e=>updateDuration(e.currentTarget)}
          onSeeked={e=>setTime(e.currentTarget.currentTime)}
          onTimeUpdate={e=>{setTime(e.currentTarget.currentTime);if(boundary.current!==null&&e.currentTarget.currentTime>=boundary.current){e.currentTarget.pause();boundary.current=null;}}}
          onError={()=>setProblem("This recording couldn’t be played in this browser.")}/>}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
          {playStart===null?<button className={action} disabled={!src||personalPlays.length>=150} onClick={()=>{
            if(!audio.current?.readyState)return;
            setPlayStart(Math.round(audio.current.currentTime*1000));setPlayTitle(activeChart?.title??"");
          }}>Mark song start at playhead</button>:<>
            <label className="text-sm">Song played <input className="min-h-11 rounded-md border border-slate-300 px-2" value={playTitle} onChange={e=>setPlayTitle(e.target.value)} maxLength={240}/></label>
            <span className="text-sm text-slate-600">Start {reviewTime(playStart)} · seek to where the playing ends</span>
            <button className={action} disabled={!src||timeMs<=playStart||!playTitle.trim()} onClick={savePlayed}>Save song through playhead</button>
            <button className={action} onClick={()=>setPlayStart(null)}>Cancel</button>
          </>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 border-t border-slate-100 pt-2">
          <p className="mr-auto text-sm text-slate-600">{activeChart ? <><span className="font-medium text-slate-950">{activeChart.title}</span>{cue?.sectionLabel?" · "+cue.sectionLabel:" · chart open at playhead"}</> : outsideAtPlayhead?"Outside Charts at playhead":"No song chart logged at the playhead"}</p>
          <button className={action+" disabled:opacity-40"} disabled={!activeChart?.chartId} onClick={()=>jump(false)}>Jump to chart</button>
          <button className={action+" disabled:opacity-40"} disabled={!activeChart?.chartId} onClick={()=>jump(true)}>Add chart annotation</button>
        </div>
        <p className="text-xs text-slate-500">Chart jumps use recorded navigation. A section is shown only when known; the audio itself isn’t aligned to individual bars.</p>
      </section>
      <div className="grid gap-5 lg:grid-cols-2">
        {timeline.outsideCharts.length>0&&<section aria-label="Outside Charts" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-semibold">Outside Charts</h2>
          <p className="text-sm text-slate-600">These sections were marked as using an outside chart. They aren’t assigned to the chart left open in Charts.</p>
          {timeline.outsideCharts.map((span,i)=><button key={i} className={action+" block"} disabled={!src}
            onClick={()=>play(span.startMs,span.endMs)}>▶ {reviewTime(span.startMs)}–{reviewTime(span.endMs)}</button>)}
        </section>}
        <section aria-label="Songs and history" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div><h2 className="font-semibold">Songs and time on chart</h2><p className="text-xs text-slate-500">Time the chart was open, not confirmed playing time.</p></div>
          {!timeline.songs.length&&<p className="text-sm text-slate-600">No chart switches were recorded. You can still review the audio and add notes.</p>}
          {timeline.songs.map((s,i)=><div key={i} className="rounded-lg border border-slate-200 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p className="text-sm font-medium">{s.title} · {reviewTime(s.ms)}</p>
              <button className={action} aria-pressed={i===historyIndex} onClick={()=>setHistoryIndex(i)}>Rehearsal history <span className="sr-only">for {s.title}</span></button>
            </div>
            {s.spans.map(span=><div key={span.startMs}>
              <button className={action} disabled={!src} onClick={()=>{setHistoryIndex(i);play(span.startMs,span.endMs);}}>▶ {reviewTime(span.startMs)}–{reviewTime(span.endMs)}</button>
              {pulse[span.startMs]&&<p className="text-xs text-slate-700">{pulse[span.startMs]}</p>}
            </div>)}
            {i===historyIndex&&historySong&&<RehearsalHistory session={session} song={historySong} onOpen={onOpen}/>}
          </div>)}
          <div className="border-t border-slate-200 pt-3"><h3 className="font-medium">Observed tempo</h3>
            {combined?<ul className="mt-2 space-y-1">{combined.tempos.map(t=><li className="text-sm" key={t.title}>{t.title} · {t.value}
              <button className={action} disabled={!src} onClick={()=>play(t.fromMs,Math.min(t.fromMs+12000,t.toMs))}>▶ {reviewTime(t.fromMs)}</button>
              </li>)}</ul>:<><button disabled={!src||!duration||!timeline.songs.length||busy||duration>MAX_TEMPO_SECONDS||(loadedAudio?.size??0)>24*1024*1024} onClick={()=>void analyse()} className={action+" disabled:opacity-40"}>{busy?"Estimating…":"Estimate tempo on this device"}</button>
            <p className="text-xs text-slate-600">{duration>MAX_TEMPO_SECONDS||(loadedAudio?.size??0)>24*1024*1024?"Local tempo estimates are limited to takes up to 12 minutes and 24 MiB.":"Estimates show where a steady pulse was found; two numbers are beat and subdivision candidates."}</p></>}
          </div>
        </section>
        <section aria-label="Markers and review notes" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div><h2 className="font-semibold">Marked spots</h2>{timeline.markers.length?timeline.markers.map(m=><button className={action+" block"} key={m.seq} disabled={!src} onClick={()=>play(m.elapsedMs-4000,m.elapsedMs+10000)}>▶ {reviewTime(m.elapsedMs)} {m.title??"Marked spot"}{m.sectionLabel?" · "+m.sectionLabel:""}</button>):<p className="text-sm text-slate-600">No spots marked in this take.</p>}</div>
          <div className="border-t border-slate-200 pt-3">
            <h2 className="font-semibold">Observed changes, spots to work on, and app feedback</h2>
            {combined?.findings.filter(n=>n.category!=="Spoken comment"&&n.category!=="Excerpt").map((n,i)=><div key={"combined-"+i} className="text-sm"><button className={action} disabled={!src} onClick={()=>play(n.fromMs??n.atMs-3000,n.toMs??n.atMs+9000)}>▶ {reviewTime(n.atMs)}</button><strong>{n.category}: </strong>{n.text}</div>)}
            {notes.some(n=>n.category!=="Spoken comment")?notes.filter(n=>n.category!=="Spoken comment").map((n,i)=><div key={i} className="text-sm"><button className={action} disabled={!src} onClick={()=>play(n.atMs-3000,n.atMs+9000)}>▶ {reviewTime(n.atMs)}</button><strong>{n.category}: </strong>{n.text}</div>):combined?null:<p className="text-sm text-slate-600">No findings added. Lyrics and chords haven’t been compared automatically.</p>}
            <form className="mt-3 space-y-2" onSubmit={e=>{e.preventDefault();add();}}>
              <label className="text-sm">Note type <select value={category} className="min-h-11 rounded-md border border-slate-300 px-2" onChange={e=>setCategory(e.target.value as ReviewNote["category"])}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
              <label className="block text-sm">Note at playback position<textarea value={draft} className="block min-h-20 w-full rounded-md border border-slate-300 p-2" onChange={e=>setDraft(e.target.value)} maxLength={500}/></label>
              <button disabled={!draft.trim()||notes.length>=150} className={action+" border border-slate-200 disabled:opacity-40"}>Save timestamped note</button>
              <p className="text-xs text-slate-600">New notes you add here stay on this device.</p>
            </form>
          </div>
        </section>
      </div>
      {combined?.findings.some(n=>n.category==="Excerpt")&&
        <section aria-label="Best of" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-semibold">Best of</h2>
          {combined.findings.filter(n=>n.category==="Excerpt").map((n,i)=><div key={i} className="text-sm">
            <button className={action} disabled={!src} onClick={()=>play(n.fromMs??n.atMs,n.toMs??n.atMs+12000)}>▶ {reviewTime(n.atMs)}</button>{n.text}
          </div>)}
        </section>}
    </main>
  </dialog>;
}
