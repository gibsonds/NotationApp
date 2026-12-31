"use client";
import {useEffect,useRef,useState} from "react";
import {browserRequestHeaders,COOKIE_SESSIONS,getAccessToken,getSnapshot} from "@/lib/auth";
import {parseSharedCues,sharedCueLabels,type SharedCue,type SharedWaveform} from "@/lib/shared-rehearsal-report";
import ListeningCopyShare from "@/components/ListeningCopyShare";
import {reviewTime} from "@/lib/rehearsal-review";
import {readEventLog,type RehearsalSession} from "@/lib/rehearsal-recording";
import {draftCues,draftKey,listeningSuggestions} from "@/lib/rehearsal-draft";
import {loadSyncedRehearsalLog} from "@/lib/rehearsal-cloud";

type Cue=SharedCue;
type WaveChoice=SharedWaveform&{take:number};
const button="min-h-11 rounded-md border px-3 text-sm font-medium text-blue-800 disabled:opacity-50";
const API=process.env.NEXT_PUBLIC_API_BASE??"";
const BASE=process.env.NEXT_PUBLIC_BASE_PATH??"";
export default function RehearsalShare({takes,waveform,listening=false}:{takes:RehearsalSession[];waveform?:WaveChoice;listening?:boolean}){
  const first=takes[0];
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState(""),[message,setMessage]=useState("");
  const [expiresAt,setExpiresAt]=useState<number>();
  const [title,setTitle]=useState("Rehearsal · "+new Date(first.startedAt).toLocaleDateString()+(listening?" · listening copy":""));
  const [days,setDays]=useState(3),[links,setLinks]=useState(""),[cues,setCues]=useState("");
  const [preview,setPreview]=useState<Cue[]>();
  const [includeWaveform,setIncludeWaveform]=useState(false);
  const [previewWaveform,setPreviewWaveform]=useState<WaveChoice>();
  const [drafts,setDrafts]=useState<Record<string,string>>();
  const [draftWarning,setDraftWarning]=useState("");
  const loading=useRef<AbortController|null>(null);
  const ids=takes.map(s=>s.id).join("/");
  const [previewIds,setPreviewIds]=useState("");
  const changed=!!preview&&ids!==previewIds;
  useEffect(()=>()=>loading.current?.abort(),[]);
  const loadDrafts=async()=>{
    if(drafts||loading.current)return;
    const request=new AbortController();
    loading.current=request;
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(25000)]);
    const text:Record<string,string>={};
    await Promise.all(takes.map(async take=>{
      try{
        const saved=localStorage.getItem(draftKey(take));
        if(saved!==null){text[take.id]=saved;return;}
        const log=take.syncedEventsBytes?await loadSyncedRehearsalLog(take,signal):
          JSON.parse(await (await readEventLog(take.owner,take.id)).text());
        text[take.id]=listeningSuggestions(take,log.events);
      }catch{
        text[take.id]="";
        if(!request.signal.aborted)setDraftWarning("Some chart activity was unavailable. Check the timestamps before sharing.");
      }
    }));
    if(!request.signal.aborted)setDrafts(text);
    loading.current=null;
  };
  const request=async (mode:"status"|"create"|"revoke",c:Cue[]=[] )=>{
    const assertOwner=()=>{
      const auth=getSnapshot();
      if(auth.status!=="signed-in"||"account:"+auth.verifiedAccount?.sub!==first.owner)
        throw new Error("Sign back in to the account that owns this rehearsal.");
    };
    assertOwner();
    const token=await getAccessToken();assertOwner();
    if(!token)throw new Error("Sign in before sharing a rehearsal.");
    const response=await fetch(API+"/rehearsals/share-owner/backup",{method:"POST",cache:"no-store",signal:AbortSignal.timeout(20000),
      headers:{"content-type":"application/json",...(COOKIE_SESSIONS?browserRequestHeaders():{authorization:"Bearer "+token})},
      body:JSON.stringify({share:mode,group:first.rehearsalId??first.id,...(listening?{listening:true}:{}),...(mode==="create"?{
        title,days,takeIds:takes.map(t=>t.id),cues:c,confirmed,...(previewWaveform?{waveforms:[previewWaveform]}:{}),
      }:{})}),
    });
    assertOwner();
    if(!response.ok)throw new Error("Couldn’t update the share. Check your connection and try again.");
    return response.json();
  };
  const action=async(mode:"status"|"create"|"revoke")=>{
    if(busy||mode==="create"&&(!preview||!confirmed||changed))return;
    setBusy(true);setError("");setMessage("");
    try{
      const data=await request(mode,preview??[]);
      setExpiresAt(data.active&&Number.isFinite(data.expiresAt)?data.expiresAt:undefined);
      if(mode==="create"){
        if(typeof data.token!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(data.token))throw new Error("A link wasn’t returned.");
        setLinks(new URL(BASE+"/shared-rehearsal/#listen="+data.token,location.origin).href);
        setPreview(undefined);setConfirmed(false);
      }else if(mode==="revoke"){setLinks("");setConfirmed(false);setMessage("Link revoked.");}
    }catch(e){setError(e instanceof Error?e.message:"Couldn’t update this share.");}
    finally{setBusy(false);}
  };
  return <section aria-label={listening?"Share listening draft":"Share rehearsal"} className={listening?"space-y-3":"space-y-3 rounded-xl border border-slate-200 bg-white p-4"}>
    <button className={button} onClick={()=>{setOpen(!open);if(!open){void action("status");if(listening)void loadDrafts();}}} aria-expanded={open}>
      {open?"Hide sharing":listening?"Review listening draft":takes.some(t=>t.processing)?"Share original audio":"Share rehearsal"}
    </button>
    {open&&<>
      <p className="text-sm">Anyone with the link can play {listening?"the selected listening copies":"the recorded audio"} until it expires or you revoke it. Only the timestamps you approve are included. Revoking stops new playback requests, but can’t retrieve audio someone already saved. Creating a link doesn’t send a message.</p>
      {expiresAt&&<div className="flex flex-wrap items-center gap-2"><p className="text-sm">Active link expires {new Date(expiresAt).toLocaleString()}.</p>
        <button className={button} disabled={busy} onClick={()=>void action("revoke")}>Revoke link</button></div>}
      {links&&<div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 text-sm">Expiring link <input readOnly value={links} onFocus={e=>e.target.select()} className="block w-full border px-2 py-2"/></label>
        <button className={button} onClick={()=>void navigator.clipboard.writeText(links).then(()=>setMessage("Link copied.")).catch(()=>setMessage("Select and copy the link above."))}>Copy link</button>
      </div>}
      {!preview&&<>
        <div className="flex flex-wrap gap-3"><label className="text-sm">Title <input className="block border px-2 py-2" value={title} onChange={e=>setTitle(e.target.value)} maxLength={100}/></label>
        <label className="text-sm">Expires in <select className="block border px-2 py-2" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={3}>3 days</option><option value={7}>7 days</option></select></label></div>
        {listening?<div className="space-y-3">
          <p className="text-sm">Review chart openings and marked spots. These are timing hints, not confirmed performances. Edit or remove labels before sharing. Add a discussion note with “0:15 | Spoken: Try a quieter ending”. Edits stay on this device until you share.</p>
          {!drafts?<p role="status">Loading timestamps…</p>:takes.map((take,i)=>
            <label key={take.id} className="block text-sm">Take {i+1} timestamps · {take.processing?.status==="ready"&&
              <>{reviewTime(take.processing.waveform.audioDurationMs)}{take.processing.partial?" · partial recording":""}</>}
              <textarea className="mt-1 block w-full rounded border p-2" rows={4} maxLength={8000} value={drafts[take.id]}
                placeholder="0:15 | Pick: Marked spot" onChange={e=>{
                  const value=e.target.value;
                  setDrafts({...drafts,[take.id]:value});
                  try{localStorage.setItem(draftKey(take),value);}
                  catch{setDraftWarning("Edits could not be saved on this device. Copy them before closing.");}
                }}/>
            </label>)}
          {draftWarning&&<p className="text-sm text-amber-800" role="status">{draftWarning}</p>}
        </div>:<label className="block text-sm">Timestamps to share (optional; use the audio player’s time)
          <textarea className="mt-1 block w-full border p-2" value={cues} onChange={e=>setCues(e.target.value)} placeholder="1 | 8:35 | Pick: Chorus and ending" maxLength={8000} rows={3}/>
        </label>}
        <p className="text-xs text-slate-600">Prefix a label with Chart:, Spoken:, or Pick: to place it in the matching section.</p>
        {waveform&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={includeWaveform} onChange={e=>setIncludeWaveform(e.target.checked)}/> Include recorded waveform for Take {waveform.take+1}</label>}
        <button className={button} disabled={busy||!title.trim()||(listening&&!drafts)} onClick={()=>{
          setError("");try{
            const chosen=listening?draftCues(takes,drafts??{}):parseSharedCues(cues,takes.length);
            for(const cue of chosen){
              const copy=takes[cue.take].processing;
              if(copy?.status==="ready"&&cue.ms>=copy.waveform.audioDurationMs)throw new Error("Timestamp is outside the captured audio.");
            }
            setPreview(chosen);setPreviewIds(ids);setPreviewWaveform(includeWaveform?waveform:undefined);setConfirmed(false);}
          catch(e){setError(e instanceof Error?e.message:"Check the timestamps.");}
        }}>Preview shared report</button>
      </>}
      {preview&&<div className="space-y-2 rounded-md border p-3">
        <p className="font-medium">{title.trim()}</p>
        <p className="text-sm">{takes.length} {takes.length===1?"take":"takes"} · {days} {days===1?"day":"days"}</p>
        {changed&&<p role="alert">The takes changed. Go back and check the new selection.</p>}
        {takes.map((take,i)=>take.processing?.status==="ready"&&<p key={take.id} className="text-sm">Take {i+1} · {reviewTime(take.processing.waveform.audioDurationMs)}
          {take.processing.partial?" · partial recording":""}{listening?" · listening copy and waveform":""}</p>)}
        {previewWaveform&&<p className="text-sm">Includes the recorded waveform for Take {previewWaveform.take+1}.</p>}
        {preview.map((c,i)=><p className="text-sm" key={i}>{sharedCueLabels[c.kind]} · Take {c.take+1} · {reviewTime(c.ms)} · {c.label}</p>)}
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={changed} onChange={e=>setConfirmed(e.target.checked)}/> I’m allowed to share {listening?"these listening copies, waveforms and timestamps":"this recorded audio"} with anyone I give the link to.</label>
        <button className={button} disabled={busy||!confirmed||changed} onClick={()=>void action("create")}>{expiresAt?"Replace active link":"Create expiring link"}</button>
        <button className={button} disabled={busy} onClick={()=>setPreview(undefined)}>Back to edit</button>
      </div>}
      {!listening&&<ListeningCopyShare source={first} waveform={takes.length===1?waveform:undefined}/>}
      {message&&<p className="text-sm" role="status">{message}</p>}
      {error&&<p className="text-sm text-amber-800" role="alert">{error}</p>}
    </>}
  </section>;
}
