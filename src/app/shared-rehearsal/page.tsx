"use client";
import {useEffect,useRef,useState} from "react";
import {z} from "zod";
import {cueDisplay,sharedCueLabels,type SharedCueKind,type SharedWaveform} from "@/lib/shared-rehearsal-report";
import {reviewTime} from "@/lib/rehearsal-review";

const API=(process.env.NEXT_PUBLIC_API_BASE??"")+"/rehearsals/shared-listen/backup";
const BASE=process.env.NEXT_PUBLIC_BASE_PATH??"";
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const waveformShape=z.object({
  bucketMs:z.number().int().min(1).max(86_400_000),
  audioDurationMs:z.number().int().min(1).max(86_400_000),
  peaks:z.array(z.number().int().min(-1).max(255)).min(1).max(512),
});
const sharedSchema=z.object({
  title:z.string().min(1).max(100),expiresAt:z.number().int().positive(),
  takes:z.array(z.object({bytes:z.number().int().positive().max(512*1024*1024),partial:z.literal(true).optional(),
    mimeType:z.enum(["audio/mp4","audio/webm","audio/ogg","audio/wav","audio/mpeg","audio/aac","audio/x-m4a"]),waveform:waveformShape.optional().catch(undefined)})).min(1).max(8),
  cues:z.array(z.object({take:z.number().int().min(0).max(7),ms:z.number().int().nonnegative(),label:z.string().max(160),kind:z.enum(["chart","spoken","pick"]).optional().catch(undefined)})).max(40),
});
type SharedReport=z.infer<typeof sharedSchema>;
async function openMedia(token:string,report:SharedReport,signal:AbortSignal){
  if(!("serviceWorker" in navigator))throw new Error("Use a current Safari, Chrome, or Firefox browser to play the private recording.");
  const folder=BASE+"/shared-rehearsal/";
  await navigator.serviceWorker.register(folder+"playback-worker.js",{scope:folder,updateViaCache:"none"});
  if(!navigator.serviceWorker.controller)await new Promise<void>((resolve,reject)=>{
    const done=()=>{navigator.serviceWorker.removeEventListener("controllerchange",done);signal.removeEventListener("abort",abort);resolve();};
    const abort=()=>{navigator.serviceWorker.removeEventListener("controllerchange",done);reject(new Error("Audio setup timed out."));};
    navigator.serviceWorker.addEventListener("controllerchange",done,{once:true});
    signal.addEventListener("abort",abort,{once:true});
    if(navigator.serviceWorker.controller)done();
    else if(signal.aborted)abort();
  });
  signal.throwIfAborted();
  const worker=navigator.serviceWorker.controller;
  if(!worker||new URL(worker.scriptURL).pathname!==folder+"playback-worker.js")throw new Error("Could not prepare secure playback.");
  const channel=new MessageChannel();
  await new Promise<void>((resolve,reject)=>{
    const abort=()=>{channel.port1.close();reject(new Error("Audio setup timed out."));};
    signal.addEventListener("abort",abort,{once:true});
    channel.port1.onmessage=e=>{channel.port1.close();signal.removeEventListener("abort",abort);if(e.data===true)resolve();else reject(new Error("Could not prepare secure playback."));};
    worker.postMessage({type:"open",api:API,token,takes:report.takes.map(({bytes,mimeType})=>({bytes,mimeType})),expiresAt:report.expiresAt},[channel.port2]);
  });
  return worker;
}

function WaveformPreview({waveform,duration,position}:{waveform:SharedWaveform;duration:number;position:number}){
  const safeDuration=Math.max(1,duration), playhead=Math.min(512,position/safeDuration*512);
  const bin=waveform.bucketMs/safeDuration*512;
  return <svg aria-label="Recorded waveform" role="img" viewBox="0 0 512 60" preserveAspectRatio="none" className="block h-16 w-full rounded-md bg-slate-100">
    <path d="M0 30H512" stroke="#cbd5e1"/>
    {waveform.peaks.map((p,i)=>p>=0&&i*bin<512?<rect key={i} x={i*bin}
      y={30-Math.max(.5,p/255*27)} width={Math.max(.5,Math.min(bin*.9,512-i*bin))}
      height={Math.max(1,p/255*54)} fill={i*bin<=playhead?"#1d4ed8":"#64748b"}/>:null)}
    <path d={`M${playhead} 0V60`} stroke="#1e40af" strokeWidth="1.5"/>
  </svg>;
}
const button="rounded-md border px-4 py-3 text-sm font-medium text-blue-800 disabled:opacity-50";
const box="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5";
export default function SharedRehearsal(){
  const [report,setReport]=useState<SharedReport>();
  const [problem,setProblem]=useState("");
  const [ready,setReady]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [durations,setDurations]=useState<Record<number,number>>({});
  const [cueProblem,setCueProblem]=useState("");
  const [time,setTime]=useState(0);
  const seekTimer=useRef<number|undefined>(undefined);
  const audio=useRef<HTMLAudioElement>(null),queuedSeek=useRef<number|null>(null);
  useEffect(()=>{
    const request=new AbortController();
    let worker:ServiceWorker|undefined;
    const go=async()=>{
      try{
        const token=new URLSearchParams(location.hash.slice(1)).get("listen");
        if(!token||!tokenPattern.test(token))throw new Error("This rehearsal link is missing or invalid.");
        const signal=AbortSignal.any([request.signal,AbortSignal.timeout(20000)]);
        const response=await fetch(API,{method:"POST",headers:{"content-type":"application/json","x-notation-request":"1"},credentials:"omit",cache:"no-store",
          redirect:"error",referrerPolicy:"no-referrer",signal,body:JSON.stringify({share:"open",token})});
        if(!response.ok)throw new Error("This link expired, was revoked, or is unavailable.");
        const data=sharedSchema.parse(await response.json());
        setReport(data);
        worker=await openMedia(token,data,signal);signal.throwIfAborted();
        setReady(true);
      }catch(e){if(!request.signal.aborted)setProblem(e instanceof Error?e.message:"This rehearsal is unavailable.");}
    };
    void go();
    return()=>{request.abort();if(seekTimer.current!==undefined)window.clearTimeout(seekTimer.current);worker?.postMessage({type:"close"});};
  },[]);
  const seek=(el:HTMLAudioElement,seconds:number)=>{
    if(Number.isFinite(el.duration) && seconds>=el.duration){
      setCueProblem("That timestamp falls after the end of this take.");
      return false;
    }
    el.currentTime=seconds;
    setTime(seconds*1000);
    return true;
  };
  const choose=(i:number,ms=0,play=true)=>{
    if(!ready)return;
    if(seekTimer.current!==undefined){window.clearTimeout(seekTimer.current);seekTimer.current=undefined;}
    setCueProblem("");
    if(i===selected&&audio.current?.readyState){
      if(seek(audio.current,ms/1000)&&play)void audio.current.play().catch(()=>{});
    }else{queuedSeek.current=ms/1000;setTime(ms);setSelected(i);}
  };
  const viewTake=selected??0, wave=report?.takes[viewTake].waveform;
  const duration=durations[viewTake]??wave?.audioDurationMs??0;
  const position=Math.min(duration||time,Math.max(0,time));
  const cueGroups:SharedCueKind[]=["chart","spoken","pick"];
  const cues=(report?.cues??[]).filter(c=>c.take<(report?.takes.length??0)).map(c=>({...c,...cueDisplay(c.label,c.kind)}));
  return <main className="mx-auto max-w-4xl space-y-5 p-5 text-slate-950 sm:p-8">
    <header className="space-y-1">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Shared rehearsal</p>
      <h1 className="text-3xl font-semibold tracking-tight">{report?.title??"Rehearsal report"}</h1>
      {report&&<p className="text-sm text-slate-600">{report.takes.length} {report.takes.length===1?"take":"takes"} · Link expires {new Date(report.expiresAt).toLocaleString()}</p>}
    </header>
    {problem&&<p role="alert" className="text-amber-900">{problem}</p>}
    {!report&&!problem&&<p role="status">Opening shared rehearsal…</p>}
    {report&&<>
      <section aria-label="Rehearsal recording" className={box}>
        <h2 className="font-semibold">{report.takes.some(t=>t.partial)?"Available audio":"Full recording"}</h2>
        {report.takes[viewTake].partial&&<p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          Partial recording. Only the captured audio is available. Chart times are approximate.
        </p>}
        <div className="flex flex-wrap gap-3">{report.takes.map((take,i)=>{
          const length=durations[i]??take.waveform?.audioDurationMs;
          return <button key={i} className={button} aria-pressed={i===selected}
            disabled={!ready} onClick={()=>choose(i,0,false)}>{take.partial?"Partial":"Full"} Take {i+1}{length!==undefined?" · "+reviewTime(length):""}</button>;
        })}</div>
        {wave&&<WaveformPreview waveform={wave} duration={duration} position={position}/>}
        {!wave&&<p className="text-sm text-slate-600">No waveform preview was shared for this take.</p>}
        {duration>0&&<label className="block text-sm text-slate-700">
          <span className="flex justify-between gap-2"><span>Seek in Take {viewTake+1}</span><span className="tabular-nums">{reviewTime(position)} / {reviewTime(duration)}</span></span>
          <input type="range" min={0} max={duration} step={1} value={position}
            aria-valuetext={reviewTime(position)} disabled={!ready}
            onChange={e=>{
              const ms=Number(e.target.value);
              setTime(ms);
              if(seekTimer.current!==undefined)window.clearTimeout(seekTimer.current);
              seekTimer.current=window.setTimeout(()=>{seekTimer.current=undefined;choose(viewTake,Math.min(ms,Math.max(0,duration-1)),false);},120);
            }} className="h-11 w-full accent-blue-700"/>
        </label>}
        {cueProblem&&<p role="status" className="text-sm text-amber-900">{cueProblem}</p>}
        {selected!==undefined&&<audio key={selected} ref={audio} aria-label="Shared rehearsal audio" controls preload="metadata"
          src={BASE+"/shared-rehearsal/media/"+selected} className="w-full"
          onLoadedMetadata={e=>{
            const el=e.currentTarget;
            if(Number.isFinite(el.duration)&&el.duration>0)setDurations(value=>({...value,[selected]:Math.round(el.duration*1000)}));
            if(queuedSeek.current!==null){seek(el,queuedSeek.current);queuedSeek.current=null;}
          }}
          onTimeUpdate={e=>{if(seekTimer.current===undefined)setTime(e.currentTarget.currentTime*1000);}}
          onError={()=>setProblem("This audio is unavailable. The link may have expired or been revoked.")}/>}
        {selected===undefined&&ready&&<p className="text-sm text-slate-600">Select a take or timestamp, then press Play.</p>}
        {!ready&&!problem&&<p role="status">Preparing secure audio playback…</p>}
      </section>
      {cueGroups.map(kind=>{
        const group=cues.filter(c=>c.kind===kind).sort((a,b)=>a.take-b.take||a.ms-b.ms);
        if(!group.length)return null;
        return <section key={kind} aria-label={sharedCueLabels[kind]} className={box}>
          <h2 className="font-semibold">{sharedCueLabels[kind]}</h2>
          {kind==="chart"&&<p className="text-sm text-slate-600">Chart activity shows what was opened, not necessarily what was played.</p>}
          <ol className="divide-y divide-slate-100">
            {group.map((c,i)=><li key={i}>
              <button className="flex min-h-11 w-full items-start gap-3 rounded-md px-1 py-2 text-left text-sm text-blue-800 disabled:opacity-50"
                disabled={!ready} onClick={()=>choose(c.take,c.ms)}>
                <span className="shrink-0 font-medium tabular-nums">Take {c.take+1} · {reviewTime(c.ms)}</span>
                <span className="min-w-0 break-words text-slate-950">{c.label}</span>
              </button>
            </li>)}
          </ol>
        </section>;
      })}
      {!cues.length&&<section className={box}><h2 className="font-semibold">Timestamps</h2><p className="text-sm text-slate-600">No timestamps were shared.</p></section>}
    </>}
  </main>;
}
