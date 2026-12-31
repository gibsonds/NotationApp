"use client";

import {useEffect,useRef,useState} from "react";
import {loadListeningCopy,retryProcessing} from "@/lib/rehearsal-cloud";
import type {RehearsalSession} from "@/lib/rehearsal-recording";
import {reviewTime} from "@/lib/rehearsal-review";
import RehearsalShare from "./RehearsalShare";
import RehearsalWaveform from "./RehearsalWaveform";

const button="min-h-11 rounded-md border px-3 text-sm font-medium text-blue-800 disabled:opacity-50";

export default function RehearsalDraft({session,takes,refresh}:{
  session:RehearsalSession;takes:RehearsalSession[];refresh:()=>void;
}){
  const [src,setSrc]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[time,setTime]=useState(0);
  const [excluded,setExcluded]=useState<string[]>([]);
  const player=useRef<HTMLAudioElement>(null),request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>()=>{if(src)URL.revokeObjectURL(src);},[src]);
  const copy=session.processing;
  if(!copy)return null;
  const ready=takes.filter(s=>s.processing?.status==="ready");
  const selected=ready.filter(s=>!excluded.includes(s.id));
  const load=async()=>{
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);setError("");
    try{
      if(copy.status==="failed"){
        await retryProcessing(session);
        if(!controller.signal.aborted)refresh();
      }else{
        const media=await loadListeningCopy(session,AbortSignal.any([controller.signal,AbortSignal.timeout(240000)]));
        if(!controller.signal.aborted)setSrc(URL.createObjectURL(media));
      }
    }catch{
      if(!controller.signal.aborted)setError("Couldn’t load the listening copy. Your original is unchanged.");
    }finally{if(!controller.signal.aborted)setBusy(false);}
  };
  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-label="Private listening draft">
    <h2 className="font-semibold">Private listening draft</h2>
    {copy.status==="queued"&&<div className="flex flex-wrap items-center gap-3">
      <p role="status" className="text-sm">Preparing a listening copy. You can close Charts.</p>
      <button className={button} onClick={refresh}>Check status</button></div>}
    {copy.status==="failed"&&<>
      <p className="text-sm text-amber-800">Processing stopped. Your original is still backed up.</p>
      <button className={button} disabled={busy} onClick={()=>void load()}>Retry processing without uploading</button>
    </>}
    {copy.status==="ready"&&<>
      <p className="text-sm">{copy.balance==="centered"?"Channels centered":copy.balance==="silent"?"Very little signal detected. Check the source before sharing.":"Stereo balance retained"}
        {" · "}{reviewTime(copy.waveform.audioDurationMs)} audio · {reviewTime(copy.activityMs)} activity</p>
      <RehearsalWaveform audio={null} duration={copy.waveform.audioDurationMs/1000} time={time}
        range={{label:"listening copy",start:0,end:copy.waveform.audioDurationMs/1000}}
        recordedPeaks={{bucketMs:copy.waveform.bucketMs,peaks:copy.waveform.peaks.map(p=>p/255)}} levelsLabel="Listening copy levels"
        disabled={!src} onSeek={s=>{if(player.current){player.current.currentTime=s;setTime(s);}}}/>
      {src?<audio aria-label="Private listening copy" className="w-full" controls src={src} ref={player}
        onTimeUpdate={e=>setTime(e.currentTarget.currentTime)} onError={()=>{setSrc("");setError("The listening copy couldn’t be played.");}}/>:
        <button className={button} disabled={busy} onClick={()=>void load()}>{busy?"Loading…":"Load listening copy ("+(copy.bytes/1e6).toFixed(1)+" MB)"}</button>}
    </>}
    {error&&<p role="alert" className="text-sm text-amber-800">{error}</p>}
    {ready.length>0&&<p className="text-sm text-slate-600">{ready.length} of {takes.length} backed-up {takes.length===1?"take has":"takes have"} a listening copy. Only ready copies can be included. Original audio and existing links stay separate.</p>}
    {ready.length>0&&takes.length>1&&<fieldset>
      <legend className="text-sm font-medium">Include in the listening link</legend>
      {ready.map(take=><label key={take.id} className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={!excluded.includes(take.id)} onChange={e=>{
          const checked=e.target.checked;
          setExcluded(previous=>checked?previous.filter(id=>id!==take.id):[...previous,take.id]);
        }}/>
        Take {takes.indexOf(take)+1} · {take.processing?.status==="ready"&&
          <>{reviewTime(take.processing.waveform.audioDurationMs)}{take.processing.partial?" · partial":""}</>}
      </label>)}
      <p className="text-xs text-slate-600">The preview numbers selected takes in order.</p>
    </fieldset>}
    {selected.length>0&&selected.length<=8&&<RehearsalShare key={selected.map(s=>s.id).join("/")} takes={selected} listening/>}
    {(selected.length>8||ready.length>0&&!selected.length)&&<p className="text-sm">Select one to eight takes for a link.</p>}
  </section>;
}
