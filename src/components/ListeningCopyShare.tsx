"use client";
import {useEffect,useRef,useState} from "react";
import {browserRequestHeaders,COOKIE_SESSIONS,getAccessToken,getSnapshot} from "@/lib/auth";
import {backupListeningCopy} from "@/lib/rehearsal-cloud";
import {measureListeningCopyWaveform} from "@/lib/listening-copy-waveform";
import {inspectListeningCopy,makeListeningCopy,type ListeningCopy} from "@/lib/rehearsal-listening-copy";
import type {RehearsalSession} from "@/lib/rehearsal-recording";
import {parseSharedCues,sharedCueLabels,type SharedCue,type SharedWaveform} from "@/lib/shared-rehearsal-report";
import {reviewTime} from "@/lib/rehearsal-review";

const API=process.env.NEXT_PUBLIC_API_BASE??"";
const BASE=process.env.NEXT_PUBLIC_BASE_PATH??"";
const button="min-h-11 rounded-md border px-3 text-sm font-medium text-blue-800 disabled:opacity-50";

export default function ListeningCopyShare({source}:{source:RehearsalSession}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [copy,setCopy]=useState<ListeningCopy>(),[title,setTitle]=useState("Rehearsal · "+new Date(source.startedAt).toLocaleDateString()+" · listening copy");
  const [days,setDays]=useState(3),[cues,setCues]=useState(""),[includeWave,setIncludeWave]=useState(true);
  const [measuredWave,setMeasuredWave]=useState<SharedWaveform>(),[waveUnavailable,setWaveUnavailable]=useState(false);
  const [preview,setPreview]=useState<SharedCue[]>(),[confirmed,setConfirmed]=useState(false);
  const [link,setLink]=useState(""),[expiresAt,setExpiresAt]=useState<number>();
  const inFlight=useRef(false);
  const [measuring,setMeasuring]=useState(false);
  const waveAbort=useRef<AbortController|null>(null);
  useEffect(()=>()=>waveAbort.current?.abort(),[]);
  const assertOwner=()=>{
    const auth=getSnapshot();
    if(auth.status!=="signed-in"||"account:"+auth.verifiedAccount?.sub!==source.owner)
      throw new Error("Sign back in to the account that owns this rehearsal.");
  };
  const perform=async(fn:()=>Promise<void>)=>{
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setError("");setNotice("");
    try{await fn();}
    catch(e){setError(e instanceof Error?e.message:"Could not publish the listening copy.");}
    finally{inFlight.current=false;setBusy(false);}
  };
  const chooseFile=(file:File|undefined)=>void perform(async()=>{
    setCopy(undefined);setPreview(undefined);setConfirmed(false);setIncludeWave(true);setMeasuredWave(undefined);setWaveUnavailable(false);
    if(!file)return;
    assertOwner();
    const inspected=await inspectListeningCopy(file);
    assertOwner();
    const selected=makeListeningCopy(source,crypto.randomUUID(),inspected.audio,inspected.durationMs,file.name);
    const controller=new AbortController();waveAbort.current=controller;setMeasuring(true);
    setNotice("Measuring waveform from the selected audio…");
    try{
      const wave=await measureListeningCopyWaveform(selected.audio,selected.durationMs,p=>setNotice("Measuring waveform locally… "+p+"%"),controller.signal);
      assertOwner();setMeasuredWave(wave);
    }catch{setWaveUnavailable(true);}
    finally{waveAbort.current=null;setMeasuring(false);}
    assertOwner();setCopy(selected);setNotice("");
  });
  const request=async(body:unknown)=>{
    assertOwner();
    const token=await getAccessToken();assertOwner();
    if(!token)throw new Error("Sign in before sharing a rehearsal.");
    const response=await fetch(API+"/rehearsals/share-owner/backup",{
      method:"POST",cache:"no-store",signal:AbortSignal.timeout(20000),
      headers:{"content-type":"application/json",...(COOKIE_SESSIONS?browserRequestHeaders():{authorization:"Bearer "+token})},
      body:JSON.stringify(body),
    });
    assertOwner();
    if(!response.ok)throw new Error("Could not update the listening-copy share. Retry; the original take is unchanged.");
    return response.json();
  };
  const publish=()=>void perform(async()=>{
    if(!copy||!preview||!confirmed||link)throw new Error("Preview and confirm the listening copy first.");
    assertOwner();
    // This is a separate, user-selected media object, not a replacement
    // for a recorded take; the original report and its link stay intact.
    setNotice("Uploading a separate listening copy to your private rehearsal storage…");
    await backupListeningCopy(copy);
    setNotice("Private backup verified. Creating the expiring report link…");
    const result=await request({share:"create",group:copy.session.id,title:title.trim(),days,
      takeIds:[copy.session.id],cues:preview,confirmed:true,
      ...(includeWave&&measuredWave?{waveforms:[{...measuredWave,take:0}]}:{})});
    if(result.active!==true||typeof result.token!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(result.token)||
      !Number.isSafeInteger(result.expiresAt)||result.expiresAt<=Date.now())
      throw new Error("No verified share link was returned. Retry with this same file.");
    setLink(new URL(BASE+"/shared-rehearsal/#listen="+result.token,location.origin).href);
    setExpiresAt(result.expiresAt);setNotice("Listening copy published. The original recording was not changed.");
    setConfirmed(false);
  });
  const revoke=()=>void perform(async()=>{
    if(!copy||!link)return;
    const result=await request({share:"revoke",group:copy.session.id});
    if(result.active!==false)throw new Error("Could not confirm the link was revoked.");
    setLink("");setExpiresAt(undefined);setPreview(undefined);setNotice("Listening-copy link revoked.");
  });
  return <section aria-label="Share processed listening copy" className="space-y-3 rounded-md border border-slate-200 p-3">
    <button className={button} aria-expanded={open} disabled={busy} onClick={()=>setOpen(v=>!v)}>
      {open?"Hide listening-copy sharing":"Share a processed listening copy"}
    </button>
    {open&&<>
      <p className="text-sm">Upload a prepared M4A (for example, a centered or balanced copy). Charts stores it privately in S3 as a separate rehearsal and shares only this file and the timestamps you choose; the original recording and its share link stay unchanged. No AWS console login is needed.</p>
      {!link&&<>
        {!preview&&<>
          <label className="block text-sm">Listening copy M4A
            <input type="file" accept=".m4a,audio/mp4,audio/x-m4a" disabled={busy} className="block w-full border p-2"
              onChange={e=>chooseFile(e.target.files?.[0])}/>
          </label>
          {copy&&<p className="text-sm">{copy.name} · {reviewTime(copy.durationMs)} · {(copy.audio.size/1e6).toFixed(1)} MB</p>}
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">Listening copy title
              <input className="block border px-2 py-2" disabled={busy} value={title} onChange={e=>setTitle(e.target.value)} maxLength={100}/>
            </label>
            <label className="text-sm">Listening copy expires in
              <select className="block border px-2 py-2" disabled={busy} value={days} onChange={e=>setDays(Number(e.target.value))}>
                <option value={1}>1 day</option><option value={3}>3 days</option><option value={7}>7 days</option>
              </select>
            </label>
          </div>
          <label className="block text-sm">Listening copy timestamps (optional; use Take 1 and the new audio’s time)
            <textarea className="mt-1 block w-full border p-2" disabled={busy} value={cues} onChange={e=>setCues(e.target.value)}
              placeholder="1 | 8:35 | Pick: Chorus and ending" maxLength={8000} rows={5}/>
          </label>
          <p className="text-xs text-slate-600">Prefix labels with Chart:, Spoken:, or Pick:. Timestamps must fall within the selected file.</p>
          {measuredWave&&<label className="flex items-start gap-2 text-sm">
            <input type="checkbox" disabled={busy} checked={includeWave} onChange={e=>setIncludeWave(e.target.checked)}/>
            Include the measured waveform from this listening copy.
          </label>}
          {waveUnavailable&&<p className="text-sm text-amber-800">Could not safely measure a waveform from this file in this browser. You can still publish its audio and timestamps.</p>}
          <button className={button} disabled={busy||!copy||!title.trim()} onClick={()=>{
            setError("");setNotice("");
            try{
              if(!copy||/[\u0000-\u001f\u007f]/.test(title)||title.trim().length>100)throw new Error("Enter a valid report title.");
              setPreview(parseSharedCues(cues,1,copy.durationMs));setConfirmed(false);
            }catch(e){setError(e instanceof Error?e.message:"Check the timestamps.");}
          }}>Preview listening-copy report</button>
        </>}
        {preview&&copy&&<div className="space-y-2 rounded-md border p-3">
          <p className="font-medium">{title.trim()}</p>
          <p className="text-sm">One separate listening copy · {reviewTime(copy.durationMs)} · {days} {days===1?"day":"days"}</p>
          {includeWave&&measuredWave&&<p className="text-sm">Includes a waveform measured from the actual listening copy.</p>}
          {preview.map((c,i)=><p key={i} className="text-sm">{sharedCueLabels[c.kind]} · {reviewTime(c.ms)} · {c.label}</p>)}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
            I’m allowed to share this listening copy and the selected timestamps with anyone I give the link to.
          </label>
          <button className={button} disabled={busy||!confirmed} onClick={publish}>Create listening-copy link</button>
          <button className={button} disabled={busy} onClick={()=>{setPreview(undefined);setConfirmed(false);}}>Edit listening copy</button>
        </div>}
      </>}
      {link&&<div className="space-y-2">
        <p className="text-sm">Active listening-copy link expires {expiresAt?new Date(expiresAt).toLocaleString():""}. Anyone with the link can play the selected audio until it expires or you revoke it.</p>
        <label className="block text-sm">Listening-copy expiring link
          <input className="block w-full border px-2 py-2" readOnly value={link} onFocus={e=>e.target.select()}/>
        </label>
        <button className={button} onClick={()=>void navigator.clipboard.writeText(link).then(()=>setNotice("Link copied.")).catch(()=>setNotice("Select and copy the link above."))}>Copy listening-copy link</button>{" "}
        <button className={button} disabled={busy} onClick={revoke}>Revoke listening-copy link</button>
      </div>}
      {measuring&&<button className={button} onClick={()=>waveAbort.current?.abort()}>Cancel waveform measurement</button>}
      {notice&&<p className="text-sm" role="status">{notice}</p>}
      {error&&<p className="text-sm text-amber-800" role="alert">{error}</p>}
    </>}
  </section>;
}
