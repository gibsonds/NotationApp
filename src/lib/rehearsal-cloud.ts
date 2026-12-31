"use client";
import type {CaptureHealth} from "./rehearsal-capture-health";
import { AUTH_ENABLED, COOKIE_SESSIONS, browserRequestHeaders, getAccessToken, getSnapshot } from "@/lib/auth";
import { MAX_REHEARSAL_BYTES, readAudio, readEventLog, putSession, type RehearsalEvent, type RehearsalSession } from "@/lib/rehearsal-recording";

import {z} from "zod";
import {plannedRehearsalSchema,type PlannedRehearsal} from "./rehearsal-plan";
import type {RehearsalPeaks} from "./rehearsal-peaks";
import {MAX_COPY_DURATION_MS,type ListeningCopy} from "./rehearsal-listening-copy";
import {combinedReviewId,combinedReviewSchema,privateReviewAudioUrl} from "./rehearsal-combined";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";
export const REHEARSAL_CLOUD_ENABLED = AUTH_ENABLED && !!API_BASE;
function assertOwner(owner: string) {
  const auth = getSnapshot();
  if (auth.status !== "signed-in" || !auth.verifiedAccount || owner !== "account:" + auth.verifiedAccount.sub)
    throw new Error("Sign in to the account that owns this rehearsal before backing it up.");
}
// Match the path the server derives from the verified subject. Checking
// the exact prefix also covers a cookie changing before a tab sees the
// cross-tab storage event. This value never selects an account on the API.
async function privatePrefix(owner:string){
  assertOwner(owner);
  const subject=new TextEncoder().encode(owner.slice("account:".length));
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",subject));
  assertOwner(owner);
  return "/accounts/"+Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("");
}
type UploadGrant = { saved: true } | { saved: false; url: string; headers: Record<string,string> };
async function grant(session: RehearsalSession, kind: "audio"|"events", blob: Blob, verifyOnly = false): Promise<UploadGrant> {
  assertOwner(session.owner);
  const token = await getAccessToken();
  assertOwner(session.owner);
  if (!token) throw new Error("Sign in to back up this rehearsal.");
  const response = await fetch(API_BASE + "/rehearsals/" + encodeURIComponent(session.id) + "/backup", {
    method:"POST", cache:"no-store",
    headers: {"content-type":"application/json", ...(COOKIE_SESSIONS ? browserRequestHeaders() : {authorization:"Bearer " + token})},
    body:JSON.stringify({kind,bytes:blob.size,mimeType:blob.type,verifyOnly,...(session.automaticReport?{capture:true}:{})}),
    signal:AbortSignal.timeout(20000),
  });
  assertOwner(session.owner);
  if (!response.ok) throw new Error(response.status === 404 || response.status === 503
    ? "Cloud recording backup is not enabled yet. Your local audio is retained."
    : "Cloud backup unavailable (" + response.status + "). Local audio is retained.");
  const data=await response.json();
  assertOwner(session.owner);
  if(typeof data?.saved!=="boolean")throw new Error("Invalid backup response. Local audio is retained.");
  return data;
}
const extensions:Record<string,string>={"audio/mp4":"m4a","audio/webm":"webm","audio/ogg":"ogg","audio/wav":"wav",
  "audio/mpeg":"mp3","audio/aac":"aac","audio/x-m4a":"m4a"};
async function upload(session:RehearsalSession,kind:"audio"|"events",blob:Blob) {
  const g=await grant(session,kind,blob);
  if (g.saved) return;
  // Only the server-selected private S3 destination, with a short-lived,
  // size-bounded, conditional PUT. Never forward auth cookies to S3.
  const url = new URL(g.url);
  const name=kind==="events"?"activity.json":"recording."+extensions[session.mimeType];
  const path=await privatePrefix(session.owner)+"/rehearsals/"+combinedReviewId.parse(session.id).toLowerCase()+"/"+name;
  const headers=new Headers(g.headers);
  const marker=headers.get("x-amz-meta-charts-capture");
  if (url.protocol !== "https:" || url.username||url.password||url.port||url.hash||
    !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)||
    url.pathname!==path||!Object.hasOwn(extensions,session.mimeType)||
    headers.get("if-none-match")!=="*"||headers.get("content-type")!==blob.type||
    (session.automaticReport?!combinedReviewId.safeParse(marker).success:marker!==null))
    throw new Error("Unexpected rehearsal backup destination.");
  assertOwner(session.owner);
  const res=await fetch(url, {method:"PUT", body:blob, headers:g.headers, credentials:"omit",
    cache:"no-store", redirect:"error", referrerPolicy:"no-referrer", signal:AbortSignal.timeout(20*60*1000)});
  if (!res.ok && res.status!==412) throw new Error("S3 upload failed (" + res.status + "). Local audio is retained.");
  const checked=await grant(session,kind,blob,true);
  if (!checked.saved) throw new Error("Cloud backup could not be verified. Local audio is retained.");
}
async function reportRequest(owner:string,id:string,body:unknown,signal:AbortSignal){
  assertOwner(owner);
  const token=await getAccessToken();
  assertOwner(owner);
  if(!token)throw new Error("Sign in to open your private rehearsal reports.");
  const response=await fetch(API_BASE+"/rehearsals/"+encodeURIComponent(id)+"/backup",{
    method:"POST",cache:"no-store",signal,
    headers:{"content-type":"application/json",...(COOKIE_SESSIONS?browserRequestHeaders():{authorization:"Bearer "+token})},
    body:JSON.stringify(body),
  });
  assertOwner(owner);
  if(!response.ok)throw new Error("Private rehearsal report sync is unavailable. Your recording is unchanged.");
  const data=await response.json();
  assertOwner(owner);
  return data;
}
export async function backupRehearsal(session:RehearsalSession, mode: "auto" | "manual" = "auto"):Promise<void> {
  if(!REHEARSAL_CLOUD_ENABLED || (mode==="auto" && (!session.autoBackup||!session.automaticReport)) ||
     session.state==="recording" || session.reportSynced || !session.bytes) return;
  assertOwner(session.owner);
  const id=combinedReviewId.parse(session.id);
  const details={bytes:session.bytes,mimeType:session.mimeType,startedAt:session.startedAt,
    endedAt:session.endedAt??session.startedAt,rehearsalId:session.rehearsalId};
  if(session.cloud!=="saved"){
    const events=await readEventLog(session.owner,session.id);
    const audio=await readAudio(session.owner,session.id);
    if(audio.size!==session.bytes||audio.type!==session.mimeType)throw new Error("Saved audio does not match this take.");
    if(session.automaticReport){
      if(!session.autoBackup||!session.rehearsalId||session.rehearsalId===session.id||!session.endedAt)
        throw new Error("Automatic reports require a finalized original take.");
      const pending=await reportRequest(session.owner,id,{prepareCapture:true,...details,eventsBytes:events.size},AbortSignal.timeout(20000));
      if(pending?.prepared!==true)throw new Error("Could not register the capture. Local audio is retained.");
    }
    await upload(session,"audio",audio);
    await upload(session,"events",events);
    assertOwner(session.owner);
    await putSession({...session,cloud:"saved"});
  }
  // Read-only verification will never upload again for a previously backed-up take.
  // Older event logs omit newer local fields; their byte count can differ after local edits.
  // The backend verifies its immutable activity object by MIME and bounded size.
  const r=await reportRequest(session.owner,id,{reportReceipt:true,...details},AbortSignal.timeout(25000));
  if(r?.ready!==true)throw new Error("Audio is backed up, but the private report was not registered.");
  assertOwner(session.owner);
  await putSession({...session,cloud:"saved",reportSynced:true});
}
/** Publish an owner-selected, time-aligned listening copy via the existing
 * write-once grants and verified receipt. The UI retains the same new ID
 * for retries; no write targets an original audio or activity object. */
export async function backupListeningCopy(copy:ListeningCopy):Promise<void>{
  const {session,audio,durationMs}=copy;
  if(!REHEARSAL_CLOUD_ENABLED||session.automaticReport||session.id!==session.rehearsalId||!combinedReviewId.safeParse(session.id).success||
     session.state!=="complete"||session.mimeType!=="audio/mp4"||audio.type!==session.mimeType||
     session.bytes!==audio.size||!audio.size||audio.size>MAX_REHEARSAL_BYTES||
     !Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>MAX_COPY_DURATION_MS||
     session.endedAt!==session.startedAt+durationMs)
    throw new Error("The listening copy is not valid.");
  assertOwner(session.owner);
  // A private, minimal activity archive: never copy chart IDs, logs,
  // private notes, songbooks, or timestamps beyond the new media duration.
  const {owner:_owner,...metadata}=session;
  void _owner;
  const events=new Blob([JSON.stringify({format:"charts-rehearsal-v1",session:metadata,events:[]})],
    {type:"application/json"});
  await upload(session,"audio",audio);
  await upload(session,"events",events);
  const r=await reportRequest(session.owner,session.id,{
    reportReceipt:true,bytes:audio.size,mimeType:session.mimeType,
    startedAt:session.startedAt,endedAt:session.endedAt,rehearsalId:session.id,
  },AbortSignal.timeout(25000));
  if(r?.ready!==true)throw new Error("The listening copy was uploaded but its private receipt was not registered. Retry with this file.");
  assertOwner(session.owner);
}

const processing=z.discriminatedUnion("status",[
  z.object({status:z.literal("queued")}),z.object({status:z.literal("failed")}),
  z.object({status:z.literal("ready"),balance:z.enum(["centered","stereo","silent"]),partial:z.boolean(),
    bytes:z.number().int().positive().max(MAX_REHEARSAL_BYTES),activityMs:z.number().int().nonnegative().max(MAX_COPY_DURATION_MS),
    waveform:z.object({audioDurationMs:z.number().int().positive().max(MAX_COPY_DURATION_MS),
      bucketMs:z.number().int().positive().max(MAX_COPY_DURATION_MS),peaks:z.array(z.number().int().min(0).max(255)).min(1).max(512)})}),
]);
const receipt=z.object({
  id:combinedReviewId,rehearsalId:combinedReviewId.optional(),
  processing:processing.optional().catch(undefined),
  startedAt:z.number().int().positive(),endedAt:z.number().int().positive(),
  bytes:z.number().int().positive().max(MAX_REHEARSAL_BYTES),
  eventsBytes:z.number().int().positive().max(8*1024*1024),
  mimeType:z.enum(["audio/mp4","audio/webm","audio/ogg","audio/wav","audio/mpeg","audio/aac","audio/x-m4a"]),
});
const catalog=z.object({reports:z.array(receipt).max(100),cursor:combinedReviewId.optional(),automaticReports:z.boolean().optional()});
export async function listSyncedRehearsals(owner:string,signal:AbortSignal,onAvailability?:(enabled:boolean)=>void):Promise<RehearsalSession[]> {
  if(!REHEARSAL_CLOUD_ENABLED)return [];
  const result:RehearsalSession[]=[];
  let cursor:string|undefined,available=false;
  do{
    const page=catalog.parse(await reportRequest(owner,"catalog",{catalog:true,cursor},signal));
    available=page.automaticReports===true;
    for(const {eventsBytes,...take} of page.reports)result.push({...take,owner,cloud:"saved",reportSynced:true,
      localAudioRemoved:true,syncedEventsBytes:eventsBytes,state:"complete",autoBackup:false,bitrate:0,chunks:0});
    cursor=page.cursor;
  }while(cursor&&!signal.aborted);
  assertOwner(owner);
  if(!signal.aborted)onAvailability?.(available);
  return result.sort((a,b)=>b.startedAt-a.startedAt);
}
export async function retryProcessing(session:RehearsalSession){
  const data=await reportRequest(session.owner,combinedReviewId.parse(session.id),{retryProcessing:true},AbortSignal.timeout(20000));
  if(data?.accepted!==true)throw new Error("Processing retry unavailable. Your backup is unchanged.");
}
export async function loadListeningCopy(session:RehearsalSession,signal:AbortSignal){
  const id=combinedReviewId.parse(session.id).toLowerCase(),copy=session.processing;
  if(copy?.status!=="ready")throw new Error("This listening copy is not ready.");
  const data=await reportRequest(session.owner,id,{listeningCopy:true},signal);
  const u=new URL(data.audioUrl);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||
     !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)||
     u.pathname!==await privatePrefix(session.owner)+"/listening/v1/"+id+"/recording.m4a")
    throw new Error("Unexpected listening copy location.");
  return fetchPrivateAudio({...session,bytes:copy.bytes,mimeType:"audio/mp4"},u.href,signal);
}
const optionalText=z.string().max(240).optional();
const timelineEvent=z.object({
  sessionId:combinedReviewId,seq:z.number().int().nonnegative(),elapsedMs:z.number().int().min(0).max(86_400_000),
  wallTime:z.number().int().positive(),kind:z.enum(["chart","scroll","visibility","marker","stop","outside-chart","back-in-charts"]),
  chartId:optionalText,title:optionalText,bookId:optionalText,sectionId:optionalText,sectionLabel:optionalText,
  position:z.number().optional(),hidden:z.boolean().optional(),
});
const waveform=z.object({bucketMs:z.number().int().min(1000).max(86000),peaks:z.array(z.number().min(0).max(1).nullable()).max(3600)});
const captureHealth=z.object({
  requestedChannels:z.number().int().min(1).max(32),
  reportedChannels:z.number().int().min(1).max(32).optional(),
  lastReceivedMs:z.number().min(0).max(86_400_000).optional(),
  lastCommittedMs:z.number().min(0).max(86_400_000).optional(),
  lastMeterMs:z.number().min(0).max(86_400_000).optional(),
  warning:z.string().max(500).optional(),channelWarning:z.string().max(500).optional(),
});
const archive=z.object({format:z.literal("charts-rehearsal-v1"),session:z.object({id:combinedReviewId,waveformPeaks:z.unknown().optional(),captureHealth:captureHealth.optional().catch(undefined),state:z.enum(["recording","complete","interrupted"]).optional().catch(undefined),plannedSet:plannedRehearsalSchema.optional().catch(undefined)}),events:z.array(timelineEvent).max(40000)});
export async function loadSyncedRehearsalLog(session:RehearsalSession,signal:AbortSignal):Promise<{events:RehearsalEvent[];waveformPeaks?:RehearsalPeaks;plannedSet?:PlannedRehearsal;captureHealth?:CaptureHealth;interrupted?:boolean}> {
  const id=combinedReviewId.parse(session.id).toLowerCase(), bytes=session.syncedEventsBytes;
  if(!bytes||!Number.isSafeInteger(bytes)||bytes<1||bytes>8*1024*1024)throw new Error("Unexpected private rehearsal activity size.");
  const data=await reportRequest(session.owner,id,{takeEvents:true,bytes},signal);
  const u=new URL(data.eventsUrl);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||
     !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)||
     u.pathname!==await privatePrefix(session.owner)+"/rehearsals/"+id+"/activity.json")
      throw new Error("Unexpected rehearsal activity location.");
  const response=await fetch(u,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal});
  assertOwner(session.owner);
  if(!response.ok||Number(response.headers.get("content-length"))!==bytes||
     response.headers.get("content-type")!=="application/json"){
    await response.body?.cancel();
    throw new Error("The rehearsal activity did not match its receipt.");
  }
  const blob=await response.blob();
  assertOwner(session.owner);
  if(blob.size!==bytes)throw new Error("The rehearsal activity did not match its receipt.");
  const log=archive.parse(JSON.parse(await blob.text()));
  assertOwner(session.owner);
  if(log.session.id.toLowerCase()!==id)throw new Error("The rehearsal activity did not match its take.");
  const peaks=waveform.safeParse(log.session.waveformPeaks);
  return {events:log.events.filter(e=>e.sessionId.toLowerCase()===id),...(peaks.success?{waveformPeaks:peaks.data}:{}),...(log.session.plannedSet?{plannedSet:log.session.plannedSet}:{}),...(log.session.captureHealth?{captureHealth:log.session.captureHealth}:{}),...(log.session.state==="interrupted"?{interrupted:true}:{})};
}

export async function loadCombinedReview(owner:string,id:string,signal:AbortSignal) {
  assertOwner(owner);
  const token=await getAccessToken();
  assertOwner(owner);
  if(!token)throw new Error("Sign in to open this rehearsal report.");
  const result=await fetch(API_BASE+"/rehearsals/"+encodeURIComponent(combinedReviewId.parse(id))+"/backup",{
    method:"POST",cache:"no-store",signal,
    headers:{"content-type":"application/json",...(COOKIE_SESSIONS?browserRequestHeaders():{authorization:"Bearer "+token})},
    body:JSON.stringify({review:true})
  });
  assertOwner(owner);
  if(!result.ok)throw new Error(result.status===401?"Sign in to open this rehearsal report.":"No combined rehearsal report was found for this account.");
  const data=await result.json();
  const manifest=combinedReviewSchema.parse(data.manifest);
  if(manifest.id!==id.toLowerCase())throw new Error("The rehearsal report didn’t match the link.");
  return {manifest,audioUrl:privateReviewAudioUrl(data.audioUrl,id)};
}

export async function loadCombinedAudio(owner:string,id:string,signal:AbortSignal) {
  const {manifest,audioUrl}=await loadCombinedReview(owner,id,signal);
  const result=await fetch(audioUrl,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal});
  assertOwner(owner);
  if(!result.ok || Number(result.headers.get("content-length"))!==manifest.bytes) {
    await result.body?.cancel();
    throw new Error("The combined audio couldn’t be loaded.");
  }
  const audio=await result.blob();
  assertOwner(owner);
  if(audio.size!==manifest.bytes || audio.type!=="audio/mp4")
    throw new Error("The combined audio didn’t match the report.");
  return audio;
}

/** An owner-only, expiring direct-audio URL. Do not persist it or send it in analytics. */
async function loadTakeAudioUrl(session:RehearsalSession,signal:AbortSignal):Promise<string> {
  assertOwner(session.owner);
  if(session.cloud!=="saved")throw new Error("Back up this take first.");
  const token=await getAccessToken();
  assertOwner(session.owner);
  if(!token)throw new Error("Sign in to play this backup.");
  const id=combinedReviewId.parse(session.id).toLowerCase();
  const result=await fetch(API_BASE+"/rehearsals/"+encodeURIComponent(id)+"/backup",{
    method:"POST",cache:"no-store",signal,
    headers:{"content-type":"application/json",...(COOKIE_SESSIONS?browserRequestHeaders():{authorization:"Bearer "+token})},
    body:JSON.stringify({takeAudio:true,bytes:session.bytes,mimeType:session.mimeType}),
  });
  assertOwner(session.owner);
  if(!result.ok)throw new Error("Could not play the private backup. The local copy is unchanged.");
  const data=await result.json();
  const u=new URL(data.audioUrl);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||
     !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)||
     !Object.hasOwn(extensions,session.mimeType)||
     u.pathname!==await privatePrefix(session.owner)+"/rehearsals/"+id+"/recording."+extensions[session.mimeType])
    throw new Error("Unexpected private audio location.");
  return u.href;
}

// Charts permits the archive only in connect-src, never directly in media-src.
// Keep the same CSP and play a bounded, verified blob rather than the signed URL.
export async function loadTakeAudio(session:RehearsalSession,signal:AbortSignal):Promise<Blob> {
  if(!Number.isSafeInteger(session.bytes)||session.bytes<=0||session.bytes>MAX_REHEARSAL_BYTES)
    throw new Error("This take has an unexpected size. The local copy is unchanged.");
  const url=await loadTakeAudioUrl(session,signal);
  return fetchPrivateAudio(session,url,signal);
}
async function fetchPrivateAudio(session:RehearsalSession,url:string,signal:AbortSignal){
  assertOwner(session.owner);
  const response=await fetch(url,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal});
  assertOwner(session.owner);
  if(!response.ok||Number(response.headers.get("content-length"))!==session.bytes||
     response.headers.get("content-type")?.toLowerCase()!==session.mimeType.toLowerCase()){
    await response.body?.cancel();
    throw new Error("The private backup did not match this take. The local copy is unchanged.");
  }
  const audio=await response.blob();
  assertOwner(session.owner);
  if(audio.size!==session.bytes||audio.type.toLowerCase()!==session.mimeType.toLowerCase())
    throw new Error("The private backup did not match this take. The local copy is unchanged.");
  return audio;
}
