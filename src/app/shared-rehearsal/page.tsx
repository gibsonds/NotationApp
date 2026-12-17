"use client";
import {useEffect,useRef,useState} from "react";
import {z} from "zod";
import {reviewTime} from "@/lib/rehearsal-review";

const API=(process.env.NEXT_PUBLIC_API_BASE??"")+"/rehearsals/shared-listen/backup";
const BASE=process.env.NEXT_PUBLIC_BASE_PATH??"";
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const sharedSchema=z.object({
  title:z.string().min(1).max(100),expiresAt:z.number().int().positive(),
  takes:z.array(z.object({bytes:z.number().int().positive().max(512*1024*1024),
    mimeType:z.enum(["audio/mp4","audio/webm","audio/ogg","audio/wav","audio/mpeg","audio/aac","audio/x-m4a"])})).min(1).max(8),
  cues:z.array(z.object({take:z.number().int().min(0).max(7),ms:z.number().int().nonnegative(),label:z.string().max(160)})).max(40),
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
    worker.postMessage({type:"open",api:API,token,takes:report.takes,expiresAt:report.expiresAt},[channel.port2]);
  });
  return worker;
}

export default function SharedRehearsal(){
  const [report,setReport]=useState<SharedReport>();
  const [problem,setProblem]=useState("");
  const [ready,setReady]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [durations,setDurations]=useState<Record<number,number>>({});
  const [cueProblem,setCueProblem]=useState("");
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
    return()=>{request.abort();worker?.postMessage({type:"close"});};
  },[]);
  const seek=(el:HTMLAudioElement,seconds:number)=>{
    if(Number.isFinite(el.duration) && seconds>=el.duration){
      setCueProblem("That timestamp falls after the end of this take.");
      return false;
    }
    el.currentTime=seconds;
    return true;
  };
  const choose=(i:number,ms=0)=>{
    if(!ready)return;
    setCueProblem("");
    if(i===selected&&audio.current?.readyState){
      if(seek(audio.current,ms/1000))void audio.current.play().catch(()=>{});
    }else{queuedSeek.current=ms/1000;setSelected(i);}
  };
  return <main className="mx-auto max-w-3xl space-y-5 p-6 text-slate-950">
    <h1 className="text-2xl font-semibold">{report?.title??"Shared rehearsal"}</h1>
    {problem&&<p role="alert">{problem}</p>}
    {!report&&!problem&&<p role="status">Opening shared rehearsal…</p>}
    {report&&<>
      <p>Link expires {new Date(report.expiresAt).toLocaleString()}. Only the full takes and timestamps shown here were shared.</p>
      {cueProblem&&<p role="status">{cueProblem}</p>}
      <div className="flex flex-wrap gap-3">{report.takes.map((_,i)=><button key={i} className="rounded-md border px-4 py-3"
        disabled={!ready} onClick={()=>choose(i)}>Full Take {i+1}{durations[i]!==undefined?" · "+reviewTime(durations[i]):""}</button>)}</div>
      {selected!==undefined&&<audio key={selected} ref={audio} aria-label="Shared rehearsal audio" controls preload="metadata"
        src={BASE+"/shared-rehearsal/media/"+selected} className="w-full"
        onLoadedMetadata={e=>{
          const el=e.currentTarget;
          if(Number.isFinite(el.duration)&&el.duration>0)setDurations(value=>({...value,[selected]:Math.round(el.duration*1000)}));
          if(queuedSeek.current!==null){seek(el,queuedSeek.current);queuedSeek.current=null;}
        }}
        onError={()=>setProblem("This audio is unavailable. The link may have expired or been revoked.")}/>}
      {report.cues.length>0&&<section aria-label="Shared timestamps"><h2 className="font-semibold">Timestamps</h2>
        {report.cues.map((c,i)=><button key={i} className="block rounded-md px-3 py-2 text-blue-800" disabled={!ready} onClick={()=>choose(c.take,c.ms)}>
          Take {c.take+1} · {reviewTime(c.ms)} · {c.label}</button>)}
      </section>}
      {!ready&&!problem&&<p role="status">Preparing secure audio playback…</p>}
    </>}
  </main>;
}
