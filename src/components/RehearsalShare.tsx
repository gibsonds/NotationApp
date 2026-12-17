"use client";
import {useState} from "react";
import {browserRequestHeaders,COOKIE_SESSIONS,getAccessToken,getSnapshot} from "@/lib/auth";
import {cueDisplay,sharedCueLabels,type SharedCueKind,type SharedWaveform} from "@/lib/shared-rehearsal-report";
import {reviewTime} from "@/lib/rehearsal-review";
import type {RehearsalSession} from "@/lib/rehearsal-recording";

type Cue={take:number;ms:number;label:string;kind:SharedCueKind};
type WaveChoice=SharedWaveform&{take:number};
function parseCues(input:string,takes:RehearsalSession[]):Cue[]{
  const rows=input.split("\n").map(s=>s.trim()).filter(Boolean);
  if(rows.length>40)throw new Error("Add up to 40 timestamps.");
  return rows.map((line,i)=>{
    const match=/^(\d+)\s*\|\s*(\d{1,4}):(\d{2})\s*\|\s*(.{1,160})$/.exec(line);
    if(!match||Number(match[3])>59)throw new Error("Line "+(i+1)+": use take | minutes:seconds | label.");
    const take=Number(match[1])-1,ms=(Number(match[2])*60+Number(match[3]))*1000,label=match[4].trim();
    if(!takes[take]||ms>86_400_000)throw new Error("Line "+(i+1)+": choose a valid timestamp and take.");
    return {take,ms,...cueDisplay(label)};
  });
}
const button="min-h-11 rounded-md border px-3 text-sm font-medium text-blue-800 disabled:opacity-50";
const API=process.env.NEXT_PUBLIC_API_BASE??"";
const BASE=process.env.NEXT_PUBLIC_BASE_PATH??"";
export default function RehearsalShare({takes,waveform}:{takes:RehearsalSession[];waveform?:WaveChoice}){
  const first=takes[0];
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState(""),[message,setMessage]=useState("");
  const [expiresAt,setExpiresAt]=useState<number>();
  const [title,setTitle]=useState("Rehearsal · "+new Date(first.startedAt).toLocaleDateString());
  const [days,setDays]=useState(3),[links,setLinks]=useState(""),[cues,setCues]=useState("");
  const [preview,setPreview]=useState<Cue[]>();
  const [includeWaveform,setIncludeWaveform]=useState(false);
  const [previewWaveform,setPreviewWaveform]=useState<WaveChoice>();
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
      body:JSON.stringify({share:mode,group:first.rehearsalId??first.id,...(mode==="create"?{
        title,days,takeIds:takes.map(t=>t.id),cues:c,confirmed,...(previewWaveform?{waveforms:[previewWaveform]}:{}),
      }:{})}),
    });
    assertOwner();
    if(!response.ok)throw new Error("Couldn’t update the share. Check your connection and try again.");
    return response.json();
  };
  const action=async(mode:"status"|"create"|"revoke")=>{
    if(busy)return;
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
  return <section aria-label="Share rehearsal" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <button className={button} onClick={()=>{setOpen(!open);if(!open)void action("status");}} aria-expanded={open}>
      {open?"Hide sharing":"Share rehearsal"}
    </button>
    {open&&<>
      <p className="text-sm">Anyone with the link can play the {takes.length===1?"full take":"full takes"} until it expires or you revoke it. The private activity log, notes, and chart links are not shared. Revoking stops new playback requests, but can’t retrieve audio someone already saved. Creating a link doesn’t send a message.</p>
      {expiresAt&&<div className="flex flex-wrap items-center gap-2"><p className="text-sm">Active link expires {new Date(expiresAt).toLocaleString()}.</p>
        <button className={button} disabled={busy} onClick={()=>void action("revoke")}>Revoke link</button></div>}
      {links&&<div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 text-sm">Expiring link <input readOnly value={links} onFocus={e=>e.target.select()} className="block w-full border px-2 py-2"/></label>
        <button className={button} onClick={()=>void navigator.clipboard.writeText(links).then(()=>setMessage("Link copied.")).catch(()=>setMessage("Select and copy the link above."))}>Copy link</button>
      </div>}
      {!preview&&<>
        <div className="flex flex-wrap gap-3"><label className="text-sm">Title <input className="block border px-2 py-2" value={title} onChange={e=>setTitle(e.target.value)} maxLength={100}/></label>
        <label className="text-sm">Expires in <select className="block border px-2 py-2" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={3}>3 days</option><option value={7}>7 days</option></select></label></div>
        <label className="block text-sm">Timestamps to share (optional; use the audio player’s time)
          <textarea className="mt-1 block w-full border p-2" value={cues} onChange={e=>setCues(e.target.value)} placeholder="1 | 8:35 | Pick: Chorus and ending" maxLength={8000} rows={3}/>
        </label>
        <p className="text-xs text-slate-600">Prefix a label with Chart:, Spoken:, or Pick: to place it in the matching section.</p>
        {waveform&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={includeWaveform} onChange={e=>setIncludeWaveform(e.target.checked)}/> Include recorded waveform for Take {waveform.take+1}</label>}
        <button className={button} disabled={busy||!title.trim()} onClick={()=>{
          setError("");try{setPreview(parseCues(cues,takes));setPreviewWaveform(includeWaveform?waveform:undefined);setConfirmed(false);}
          catch(e){setError(e instanceof Error?e.message:"Check the timestamps.");}
        }}>Preview shared report</button>
      </>}
      {preview&&<div className="space-y-2 rounded-md border p-3">
        <p className="font-medium">{title.trim()}</p>
        <p className="text-sm">{takes.length} full {takes.length===1?"take":"takes"} · {days} {days===1?"day":"days"}</p>
        {previewWaveform&&<p className="text-sm">Includes the recorded waveform for Take {previewWaveform.take+1}.</p>}
        {preview.map((c,i)=><p className="text-sm" key={i}>{sharedCueLabels[c.kind]} · Take {c.take+1} · {reviewTime(c.ms)} · {c.label}</p>)}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I’m allowed to share this full audio with anyone I give the link to.</label>
        <button className={button} disabled={busy||!confirmed} onClick={()=>void action("create")}>{expiresAt?"Replace active link":"Create expiring link"}</button>
        <button className={button} disabled={busy} onClick={()=>setPreview(undefined)}>Back to edit</button>
      </div>}
      {message&&<p className="text-sm" role="status">{message}</p>}
      {error&&<p className="text-sm text-amber-800" role="alert">{error}</p>}
    </>}
  </section>;
}
