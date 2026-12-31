"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AUTH_ENABLED, BeforeSongbookSwitchEvent, getSnapshot, subscribe } from "@/lib/auth";
import { songbookScopeIsCurrent } from "@/lib/songbook-storage";
import { useScoreStore } from "@/store/score-store";
import { appendChunk, appendEvent, chooseRecordingMime, discardBackedUpAudio, elapsedLabel, listRehearsals,
  MAX_REHEARSAL_BYTES, putSession, readAudio, readEventLog, recordingExtension,
  type RehearsalEvent, type RehearsalMarker, type RehearsalPerformControls, type RehearsalSession } from "@/lib/rehearsal-recording";
import {readPerformRehearsalSection} from "@/lib/rehearsal-chart-jump";
import {captureChannelText,CHUNK_INTERVAL_MS,createCaptureHealth} from "@/lib/rehearsal-capture-health";
import {watchRehearsalPeaks} from "@/lib/rehearsal-peaks";
import {getSongs} from "@/lib/song-bank";
import {getSets} from "@/lib/song-sets";
import {OpenStandaloneRehearsalEvent,rehearsalPlans} from "@/lib/rehearsal-plan";
import {discoverRehearsalInputs,missingRehearsalInput,rehearsalAudioConstraints,type RehearsalInput,type RehearsalInputMode} from "@/lib/rehearsal-input";
import {checkRecordedInput,checkMatchesMode,describeInputCheck,prepareRecordingInput,type InputCheck,type PreparedInput} from "@/lib/rehearsal-input-check";
import {shareWaveform} from "@/lib/shared-rehearsal-report";
import RehearsalShare from "@/components/RehearsalShare";
import RehearsalReview from "@/components/RehearsalReview";
import { backupRehearsal, listSyncedRehearsals, loadCombinedReview, REHEARSAL_CLOUD_ENABLED } from "@/lib/rehearsal-cloud";

import {combinedReviewId,pendingCombinedReview,type CombinedReview} from "@/lib/rehearsal-combined";
type RehearsalView={session:RehearsalSession;atMs:number;combined?:CombinedReview};

type Phase="idle"|"starting"|"recording"|"paused"|"stopping";
type EventData=Omit<RehearsalEvent,"sessionId"|"seq"|"elapsedMs"|"wallTime">;
interface Active {
  session:RehearsalSession; recorder:MediaRecorder; stream:MediaStream;
  origin:number; pausedAt:number|null; outsideChart:boolean; chartContext:boolean; stopRequested:boolean; queue:Promise<void>; seq:number; failure:string;
  health:ReturnType<typeof createCaptureHealth>; cleanup:()=>void; log:(event:EventData)=>Promise<boolean>;
}
const audioElapsed=(a:Active)=>Math.max(0,(a.pausedAt??performance.now())-a.origin);
const control="min-h-11 rounded-lg px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-blue-500";
function currentOwner():string|null {
  if (!AUTH_ENABLED) return "local-device";
  const a=getSnapshot();
  return a.status==="signed-in" && a.verifiedAccount && a.memberships.some(b=>b.songbookId===a.activeSongbookId)
    && songbookScopeIsCurrent() ? "account:"+a.verifiedAccount.sub : null;
}
function chartEvent():EventData {
  const s=useScoreStore.getState();
  return {kind:"chart",chartId:s.uiState.currentSongId??s.score?.id,title:s.score?.title,bookId:getSnapshot().activeSongbookId??undefined};
}
function download(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a"); a.href=url; a.download=name;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function errorText(error:unknown) {
  return error instanceof Error ? error.message : "Unexpected recording error.";
}
function filename(s:RehearsalSession) {
  return "Rehearsal-"+new Date(s.startedAt).toISOString().replace(/[:.]/g,"-");
}

export default function RehearsalRecorder({ onMarkerReady,onControlsReady,performMode=false }: {
  performMode?: boolean;
  onMarkerReady?: (marker: RehearsalMarker | null) => void;
  onControlsReady?: (controls:RehearsalPerformControls|null)=>void;
}) {
  const auth=useSyncExternalStore(subscribe,getSnapshot,getSnapshot);
  const owner=currentOwner();
  const [open,setOpen]=useState(false);
  const [review,setReview]=useState<RehearsalView|null>(null);
  const [resumeReview,setResumeReview]=useState<RehearsalView|null>(null);
  const [phase,setPhase]=useState<Phase>("idle");
  const [outsideChart,setOutsideChart]=useState(false);
  const [elapsed,setElapsed]=useState(0);
  const [captureWarning,setCaptureWarning]=useState("");
  const [captureFailed,setCaptureFailed]=useState(false);
  const [channelWarning,setChannelWarning]=useState("");
  const [channelInfo,setChannelInfo]=useState("");
  const [channelSignal,setChannelSignal]=useState("");
  const [currentRehearsal,setCurrentRehearsal]=useState<{owner:string;id:string}|null>(null);
  const continuingId=currentRehearsal?.owner===owner?currentRehearsal?.id:undefined;
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [sessions,setSessions]=useState<RehearsalSession[]>([]);
  const [catalog,setCatalog]=useState<{owner:string;rows:RehearsalSession[]}|null>(null);
  const [catalogVersion,setCatalogVersion]=useState(0);
  const [catalogStatus,setCatalogStatus]=useState<{owner:string;error:boolean}|null>(null);
  useEffect(()=>{
    if(!owner||!open||!REHEARSAL_CLOUD_ENABLED)return;
    const request=new AbortController();
    void listSyncedRehearsals(owner,AbortSignal.any([request.signal,AbortSignal.timeout(25000)]))
      .then(rows=>{if(!request.signal.aborted&&currentOwner()===owner){setCatalog({owner,rows});setCatalogStatus({owner,error:false});}})
      .catch(()=>{if(!request.signal.aborted&&currentOwner()===owner)setCatalogStatus({owner,error:true});});
    return ()=>request.abort();
  },[owner,open,catalogVersion]);
  const [uploading,setUploading]=useState<string|null>(null);
  const [logActivity,setLogActivity]=useState(true);
  const [standaloneMode,setStandaloneMode]=useState(false);
  const [keepAwake,setKeepAwake]=useState(true);
  const [planKey,setPlanKey]=useState("");
  const [input,setInput]=useState<RehearsalInput>();
  const [inputs,setInputs]=useState<RehearsalInput[]>([]);
  const [inputSetup,setInputSetup]=useState(false);
  const [inputMode,setInputMode]=useState<RehearsalInputMode>("mono");
  const [testBusy,setTestBusy]=useState(false);
  const [testResult,setTestResult]=useState<{owner:string;deviceId:string;mode:RehearsalInputMode;check?:InputCheck;error?:string}>();
  const [allowUnverified,setAllowUnverified]=useState(false);
  const checkedInput=testResult?.owner===owner&&testResult.deviceId===(input?.id??"")&&testResult.mode===inputMode?testResult:undefined;
  const testPassed=checkMatchesMode(checkedInput?.check,inputMode);
  const inputReady=inputMode.startsWith("center-")?testPassed:(inputMode==="mono"&&!checkedInput)||testPassed||allowUnverified;
  const invalidateInput=()=>{setTestResult(undefined);setAllowUnverified(false);};
  const choosingInput=useRef(false);
  const plans=owner&&open&&phase==="idle"?rehearsalPlans(getSongs(),getSets()):[];
  const selectedPlan=plans.find(p=>p.key===planKey)?.plan;
  const active=useRef<Active|null>(null);
  const [combinedBusy,setCombinedBusy]=useState(false);
  const [recentCombined,setRecentCombined]=useState("");
  const [linkId,setLinkId]=useState("");
  const combinedRequest=useRef<AbortController|null>(null);
  const openCombined=useCallback(async(account:string,id:string)=>{
    if(active.current||starting.current||account!==currentOwner())return;
    combinedRequest.current?.abort();
    const request=new AbortController();
    combinedRequest.current=request;
    setOpen(true);setError("");setCombinedBusy(true);
    try {
      const {manifest}=await loadCombinedReview(account,id,AbortSignal.any([request.signal,AbortSignal.timeout(20000)]));
      if(request.signal.aborted||account!==currentOwner()||active.current||starting.current)return;
      const session:RehearsalSession={id:manifest.id,owner:account,startedAt:manifest.startedAt,endedAt:manifest.endedAt,
        mimeType:"audio/mp4",bitrate:0,bytes:manifest.bytes,chunks:0,state:"complete",autoBackup:false,cloud:"saved"};
      setReview({session,atMs:0,combined:manifest});setOpen(false);
      try{localStorage.setItem("charts-last-combined:"+account,manifest.id);}catch{/* optional shortcut */}
      setRecentCombined(manifest.id);
    }catch(e){
      if(!request.signal.aborted && account===currentOwner())setError(errorText(e));
    }finally {if(combinedRequest.current===request){combinedRequest.current=null;setCombinedBusy(false);}}
  },[]);
  useEffect(()=>{
    const parsed=combinedReviewId.safeParse(new URLSearchParams(window.location.search).get("rehearsal")??
      sessionStorage.getItem(pendingCombinedReview));
    if(parsed.success)setLinkId(parsed.data);
  },[]);
  useEffect(()=>{
    setRecentCombined("");
    if(owner){
      try{const id=combinedReviewId.safeParse(localStorage.getItem("charts-last-combined:"+owner));if(id.success)setRecentCombined(id.data);}catch{/* no shortcut */}
    }
    return()=>{combinedRequest.current?.abort();};
  },[owner]);
  useEffect(()=>{
    if(!owner||!linkId||phase!=="idle")return;
    const url=new URL(window.location.href);
    url.searchParams.delete("rehearsal");window.history.replaceState(window.history.state,"",url);
    sessionStorage.removeItem(pendingCombinedReview);
    setLinkId("");void openCombined(owner,linkId);
  },[owner,linkId,phase,openCombined]);
  const mark = useCallback<RehearsalMarker>(async section => {
    const a=active.current;
    if (!a || a.recorder.state!=="recording" || a.session.owner!==currentOwner()) return false;
    return a.log(a.outsideChart||!a.chartContext?{kind:"marker"}:{...chartEvent(),...section,kind:"marker"});
  },[]);
  useEffect(()=>{
    onMarkerReady?.(phase==="recording" ? mark : null);
    return ()=>onMarkerReady?.(null);
  },[mark,onMarkerReady,phase]);
  const starting=useRef(false);
  const mounted=useRef(true);
  const uploadingRef=useRef(false);
  const [consent,setConsent]=useState(false);
  const refresh=async (account:string) => {
    try {
      const rows=await listRehearsals(account);
      if (mounted.current && currentOwner()===account) setSessions(rows);
    } catch(e) {if(mounted.current) setError(errorText(e));}
  };
  const syncPending=async(account:string, manualId:string) => {
    if (!REHEARSAL_CLOUD_ENABLED || uploadingRef.current || active.current || starting.current || currentOwner()!==account) return;
    uploadingRef.current=true;
    if (mounted.current) {setError("");setNotice("");}
    try {
      const rows=await listRehearsals(account);
      for(const s of rows) {
        if(s.owner!==account || s.id!==manualId || s.reportSynced || s.state==="recording" || !s.bytes) continue;
        if(currentOwner()!==account || active.current || starting.current) break;
        if(mounted.current) setUploading(s.id);
        await backupRehearsal(s, "manual");
        if(mounted.current && currentOwner()===account) {setNotice("Private rehearsal report saved to your Charts account.");setCatalogVersion(v=>v+1);}
      }
    } catch(e) {if(mounted.current) setError(errorText(e));}
    finally {
      uploadingRef.current=false;
      if(mounted.current) setUploading(null);
      await refresh(account);
    }
  };

  const stop=useCallback(() => {
    const a=active.current;
    if (!a || a.recorder.state==="inactive") return;
    a.stopRequested=true;
    if(mounted.current) setPhase("stopping");
    a.log({kind:"stop"});
    try {a.recorder.stop();} catch(e) {
      a.failure=errorText(e);
      a.stream.getTracks().forEach(t=>t.stop());
    }
  },[]);
  const togglePause=useCallback(()=>{
    const a=active.current;
    if(!a||currentOwner()!==a.session.owner)return;
    try {
      if(a.recorder.state==="recording"){
        a.recorder.pause();a.health.pause(performance.now());setCaptureWarning("");setChannelWarning("");setChannelSignal("Paused");
        a.pausedAt=performance.now();
        setElapsed(audioElapsed(a));setPhase("paused");
      } else if(a.recorder.state==="paused" && a.pausedAt!==null){
        a.recorder.resume();a.health.resume(performance.now());
        a.origin+=performance.now()-a.pausedAt;
        a.pausedAt=null;
        // The player might have moved to a different chart while paused.
        if(!a.outsideChart)void a.log(chartEvent());
        setPhase("recording");
      }
    }catch(e){setError("Unable to pause or resume: "+errorText(e));setOpen(true);}
  },[]);
  const toggleOutsideChart=useCallback(()=>{
    const a=active.current;
    if(!a||a.recorder.state!=="recording"||currentOwner()!==a.session.owner)return;
    a.outsideChart=!a.outsideChart;
    setOutsideChart(a.outsideChart);
    void a.log({kind:a.outsideChart?"outside-chart":"back-in-charts"});
    if(!a.outsideChart)void a.log(chartEvent());
  },[]);
  const newTake=useCallback(()=>{setOpen(true);setConsent(false);},[]);
  useEffect(()=>{
    const live=phase==="recording"||phase==="paused"||phase==="stopping";
    onControlsReady?.(live||phase==="idle"&&continuingId ? {
      phase:live?phase:"saved",togglePause,stop,newTake,outsideChart,toggleOutsideChart,
    }:null);
    return()=>onControlsReady?.(null);
  },[phase,continuingId,onControlsReady,togglePause,stop,newTake,outsideChart,toggleOutsideChart]);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{
      mounted.current=false;
      const a=active.current;
      if(a && a.recorder.state!=="inactive") {
        a.failure=a.failure||"Charts closed before recording finished.";
        try {a.recorder.stop();} catch {a.stream.getTracks().forEach(t=>t.stop());}
      }
    };
  },[]);
  useEffect(()=>{
    const a=active.current;
    if (a && a.session.owner!==currentOwner()) {
      a.failure="Account or songbook session changed; recording stopped.";
      stop();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[auth]);
  useEffect(()=>{
    if(!owner) return;
    void refresh(owner);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[owner]);
  useEffect(()=>{
    const enterStandalone=()=>{
      if(!currentOwner())return;
      if(!active.current&&!starting.current){setStandaloneMode(true);setLogActivity(false);}
      setOpen(true);
    };
    window.addEventListener(OpenStandaloneRehearsalEvent,enterStandalone);
    return ()=>window.removeEventListener(OpenStandaloneRehearsalEvent,enterStandalone);
  },[]);
  useEffect(()=>{
    const media=navigator.mediaDevices;
    const changed=()=>{setTestResult(undefined);setAllowUnverified(false);};
    changed();media?.addEventListener?.("devicechange",changed);
    return ()=>media?.removeEventListener?.("devicechange",changed);
  },[owner]);
  const testMicrophone=async()=>{
    const account=currentOwner(),media=navigator.mediaDevices,deviceId=input?.id??"",mode=inputMode;
    if(!account||!consent||choosingInput.current||active.current||starting.current||!media?.getUserMedia)return;
    choosingInput.current=true;setInputSetup(true);setTestBusy(true);setError("");setNotice("");invalidateInput();
    let raw:MediaStream|undefined,prepared:PreparedInput|undefined;
    try {
      raw=await media.getUserMedia(rehearsalAudioConstraints(deviceId,mode));
      const received=raw.getAudioTracks()[0]?.getSettings?.().deviceId;
      if(deviceId&&received&&received!==deviceId)throw new Error("The browser did not use the selected microphone.");
      if(!mounted.current||currentOwner()!==account)throw new Error("Microphone test cancelled.");
      prepared=await prepareRecordingInput(raw,mode);
      const check=await checkRecordedInput(prepared.stream);
      if(mounted.current&&currentOwner()===account)setTestResult({owner:account,deviceId,mode,check});
    }catch(e){
      if(mounted.current&&currentOwner()===account)setTestResult({owner:account,deviceId,mode,error:errorText(e)});
    }finally{
      prepared?.close();raw?.getTracks().forEach(t=>t.stop());
      choosingInput.current=false;if(mounted.current){setInputSetup(false);setTestBusy(false);}
    }
  };
  const chooseMicrophone=async()=>{
    const account=currentOwner(),media=navigator.mediaDevices;
    if(!account||choosingInput.current||active.current||starting.current)return;
    if(!media?.enumerateDevices||!media?.getUserMedia){
      setNotice("This browser doesn’t expose microphone choices. Use System default.");return;
    }
    if(media.getSupportedConstraints?.().deviceId!==true){
      setNotice("Choose the microphone in your system settings. This browser does not let Charts pick it.");return;
    }
    choosingInput.current=true;setInputSetup(true);setError("");setNotice("");invalidateInput();
    try {
      const choices=await discoverRehearsalInputs(media);
      if(mounted.current&&currentOwner()===account){
        setInputs(choices);
        if(!choices.length)setNotice("This browser does not expose a named microphone. Use System default.");
      }
    }catch{if(mounted.current&&currentOwner()===account)setError("Couldn’t list microphones. Allow microphone access, or use System default.");}
    finally{choosingInput.current=false;if(mounted.current)setInputSetup(false);}
  };
  useEffect(()=>{
    const preserveRecording=(event:Event)=>{
      if(starting.current || active.current || choosingInput.current) {
        event.preventDefault();
        setOpen(true);
        setError(choosingInput.current?"Finish microphone selection before switching songbooks.":"Stop and save this take before switching songbooks.");
      }
    };
    window.addEventListener(BeforeSongbookSwitchEvent,preserveRecording);
    return ()=>window.removeEventListener(BeforeSongbookSwitchEvent,preserveRecording);
  },[]);
  useEffect(()=>{
    if(phase!=="recording" && phase!=="paused" && phase!=="stopping") return;
    const t=window.setInterval(()=>{if(active.current)setElapsed(audioElapsed(active.current));},500);
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};
    window.addEventListener("beforeunload",warn);
    return ()=>{window.clearInterval(t);window.removeEventListener("beforeunload",warn);};
  },[phase]);

  const start=async(rehearsalId?:string)=>{
    if(starting.current || active.current || choosingInput.current || !consent || !inputReady) return;
    const account=currentOwner();
    if(!account){setError("Open your signed-in songbook first.");return;}
    if(!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==="undefined"){
      setError("This browser cannot record audio. Use your own recorder for tonight.");return;
    }
    const inputId=input?.id??"";
    const plannedSet=rehearsalId?sessions.find(s=>s.owner===account&&s.rehearsalId===rehearsalId&&s.plannedSet)?.plannedSet:selectedPlan;
    starting.current=true;
    setPhase("starting");setOutsideChart(false);setError("");setNotice("");setElapsed(0);setCaptureWarning("");setChannelWarning("");setChannelInfo("");setChannelSignal("");setCaptureFailed(false);
    let stream:MediaStream|undefined,prepared:PreparedInput|undefined;
    let created:RehearsalSession|undefined;
    try {
      stream=await navigator.mediaDevices.getUserMedia(rehearsalAudioConstraints(inputId,inputMode));
      const track=stream.getAudioTracks?.()[0];
      const settings=track?.getSettings?.();
      const reported=Number.isInteger(settings?.channelCount)&&settings!.channelCount!>0?settings!.channelCount:undefined;
      const received=settings?.deviceId;
      const health=createCaptureHealth(reported,performance.now(),inputMode,checkedInput?.check?.kind);
      if(inputId&&received&&received!==inputId)throw new Error("The browser did not use the selected microphone. Reconnect it or choose System default.");
      if(!mounted.current || currentOwner()!==account) throw new Error("Account changed; recording cancelled.");
      const mime=chooseRecordingMime(m=>MediaRecorder.isTypeSupported(m));
      prepared=await prepareRecordingInput(stream,inputMode);
      if(!mounted.current||currentOwner()!==account)throw new Error("Account changed; recording cancelled.");
      const recorder=new MediaRecorder(prepared.stream,{audioBitsPerSecond:160000,...(mime?{mimeType:mime}:{})});
      const baseMime=recorder.mimeType.split(";")[0] || mime?.split(";")[0] || "audio/webm";
      const session:RehearsalSession={id:crypto.randomUUID(),owner:account,rehearsalId:rehearsalId??crypto.randomUUID(),startedAt:Date.now(),mimeType:baseMime,
        bitrate:recorder.audioBitsPerSecond||160000,state:"recording",bytes:0,chunks:0,
        autoBackup:false,captureHealth:health.snapshot(),...(plannedSet?{plannedSet}:{})};
      await putSession(session);created=session;
      if(!mounted.current || currentOwner()!==account) throw new Error("Account changed; recording cancelled.");
      const a:Active={session,recorder,stream,origin:performance.now(),pausedAt:null,outsideChart:false,chartContext:!standaloneMode||logActivity,stopRequested:false,queue:Promise.resolve(),seq:0,failure:"",
        health,cleanup:()=>{},log:async()=>false};
      active.current=a;
      let peaks:ReturnType<typeof watchRehearsalPeaks>;
      let logFailed=false, lastScroll=-Infinity;
      const fail=(message:string)=>{a.failure=message;if(mounted.current){setError(message);setCaptureFailed(true);}stop();};
      a.log=(event)=>{
        // Tapped cues are intentional even when passive chart activity is off.
        const explicit=event.kind==="marker"||event.kind==="outside-chart"||event.kind==="back-in-charts"||event.kind==="visibility";
        if ((!logActivity&&!explicit&&event.kind!=="stop")||(a.pausedAt!==null&&event.kind!=="stop")||
            (a.outsideChart&&(event.kind==="chart"||event.kind==="scroll")))return Promise.resolve(false);
        const row:RehearsalEvent={...event,sessionId:session.id,seq:a.seq++,elapsedMs:Math.round(audioElapsed(a)),wallTime:Date.now()};
        const saved=a.queue.then(async()=>{
          if(logFailed&&!explicit)return false;
          await appendEvent(row);
          return true;
        }).catch(e=>{
          logFailed=true;
          if(mounted.current)setError("Activity log incomplete: "+errorText(e)+". Audio capture continues.");
          return false;
        });
        a.queue=saved.then(()=>{});
        return saved;
      };
      recorder.ondataavailable=(event)=>{
        if(!event.data.size)return;
        const blob=event.data;
        const capturedAt=audioElapsed(a);health.received(performance.now(),capturedAt);
        a.queue=a.queue.then(async()=>{
          if(a.session.bytes+blob.size>MAX_REHEARSAL_BYTES) {
            fail("512 MiB recording limit reached. Earlier audio is retained; export and start a new session.");
            return;
          }
          // Snapshot metadata and commit it atomically with this chunk.
          const next={...a.session,captureHealth:{...health.snapshot(),lastCommittedMs:Math.round(capturedAt)},bytes:a.session.bytes+blob.size,chunks:a.session.chunks+1,waveformPeaks:peaks?.snapshot()};
          await appendChunk(next,a.session.chunks,blob);
          a.session=next;health.committed(performance.now(),capturedAt);
        }).catch(e=>fail("Local audio write failed: "+errorText(e)+". Earlier chunks may be recoverable."));
      };
      const unsubscribe=useScoreStore.subscribe((s,previous)=>{
        if(s.uiState.currentSongId!==previous.uiState.currentSongId||s.score?.id!==previous.score?.id) a.log(chartEvent());
      });
      let wake:WakeLockSentinel|undefined;
      const requestWake=async()=>{
        if(!keepAwake||!navigator.wakeLock||document.hidden||active.current!==a||wake&&!wake.released) return;
        try {
          const lock=await navigator.wakeLock.request("screen");
          if(active.current===a)wake=lock;else await lock.release();
        }catch{/* Recording stays available; wake lock is best effort. */}
      };
      let suspendedSince:number|undefined;
      const checkHealth=()=>{
        if(active.current!==a||recorder.state!=="recording"){suspendedSince=undefined;return;}
        // Do not continue recording an empty processed stream if iPadOS
        // suspends its audio graph. Retain all earlier committed chunks.
        if(!prepared?.running()&&!document.hidden){
          suspendedSince??=performance.now();
          if(mounted.current)setCaptureWarning("Centered input processing is suspended. Keep Charts open.");
          if(performance.now()-suspendedSince>=5000&&!a.failure)fail("Centered input processing stopped. Earlier audio is retained; try native mono.");
          return;
        }
        suspendedSince=undefined;
        const result=health.check(performance.now(),!!track?.muted,!!peaks);
        if(mounted.current){setCaptureWarning(result.warning);setChannelWarning(result.channelWarning);setChannelSignal(result.signal);}
        if(result.fatal&&!a.failure){
          fail(result.warning+" Saved audio is partial; start a new take after checking the input.");
        }
      };
      const visibility=()=>{suspendedSince=undefined;health.visibility(performance.now(),document.hidden);a.log({kind:"visibility",hidden:document.hidden});checkHealth();if(!document.hidden)void requestWake();};
      const healthTimer=window.setInterval(checkHealth,1000);
      const scroll=(event:Event)=>{
        const target=event.target;
        if(!(target instanceof HTMLElement)||performance.now()-lastScroll<2000)return;
        // Only capture scroll positions from chart containers, never text
        // or unrelated input/click payloads. These are alignment hints.
        const performScroll=target.matches("[data-rehearsal-perform-scroll]");
        if(!performScroll&&!target.querySelector("[data-bar-line]"))return;
        lastScroll=performance.now();
        const section=performScroll?readPerformRehearsalSection(target):undefined;
        a.log({...chartEvent(),...section,kind:"scroll",position:Math.round(Math.max(target.scrollTop,target.scrollLeft))});
      };
      const ended=()=>{if(recorder.state!=="inactive")fail("Microphone disconnected or interrupted. Saved audio may be partial.");};
      document.addEventListener("visibilitychange",visibility);
      document.addEventListener("scroll",scroll,true);
      stream.getTracks().forEach(t=>{t.addEventListener("ended",ended);t.addEventListener("mute",checkHealth);t.addEventListener("unmute",checkHealth);});
      a.cleanup=()=>{
        peaks?.stop();prepared?.close();window.clearInterval(healthTimer);
        unsubscribe();
        document.removeEventListener("visibilitychange",visibility);
        document.removeEventListener("scroll",scroll,true);
        a.stream.getTracks().forEach(t=>{t.removeEventListener("ended",ended);t.removeEventListener("mute",checkHealth);t.removeEventListener("unmute",checkHealth);t.stop();});
        if(wake)void wake.release().catch(()=>{});
      };
      recorder.onerror=()=>fail("Recorder reported an error. Earlier saved audio is retained.");
      recorder.onstop=()=>{
        if(!a.stopRequested&&!a.failure) {
          a.failure="The browser stopped audio capture unexpectedly. Saved audio may be partial.";
          void a.log({kind:"stop"});
          if(mounted.current)setError(a.failure);
        }
        a.cleanup();
        if(mounted.current)setPhase("stopping");
        void (async()=>{
          await a.queue;
          const saved:RehearsalSession={...a.session,captureHealth:health.snapshot(),waveformPeaks:peaks?.snapshot(),endedAt:Date.now(),state:a.failure?"interrupted":"complete",error:a.failure||(logFailed?"Activity log incomplete":undefined)};
          try {
            await putSession(saved);
            if(mounted.current&&currentOwner()===account) {
              if(saved.bytes && saved.rehearsalId)setCurrentRehearsal({owner:account,id:saved.rehearsalId});
              setCaptureWarning("");setChannelWarning("");setCaptureFailed(saved.state==="interrupted");
              setNotice(saved.bytes?saved.state==="interrupted"?"Partial take saved on this device. Check the microphone and start another take.":"Take saved on this device. Back up now when you’re on Wi-Fi.":"No audio data was captured.");
              setOpen(true);
            }
          }catch(e){if(mounted.current)setError("Could not finalize recording: "+errorText(e));}
          finally {
            if(active.current===a)active.current=null;
            if(mounted.current)setPhase("idle");
            await refresh(account);
          }
        })();
      };
      recorder.start(CHUNK_INTERVAL_MS);
      a.origin=performance.now();
      health.resume(a.origin);health.visibility(a.origin,document.hidden);
      peaks=watchRehearsalPeaks(prepared.stream,()=>a.recorder.state==="recording"?audioElapsed(a):null,(at,channels)=>health.meter(performance.now(),at,channels));
      setChannelInfo(captureChannelText(reported,inputMode,checkedInput?.check?.kind));
      a.log(chartEvent());
      setConsent(false);setPhase("recording");setOpen(false);
      void requestWake();
    } catch(e) {
      const a=active.current;
      if(a){a.cleanup();active.current=null;}
      prepared?.close();stream?.getTracks().forEach(t=>t.stop());
      if(created)await putSession({...created,state:"interrupted",endedAt:Date.now(),error:errorText(e)}).catch(()=>{});
      if(mounted.current){setError(inputId&&missingRehearsalInput(e)?"The selected microphone is unavailable. Reconnect it or choose System default. Nothing was recorded.":errorText(e));setPhase("idle");}
    } finally{starting.current=false;}
  };

  const exportFile=async(s:RehearsalSession,log:boolean)=>{
    if(currentOwner()!==s.owner||(!log&&s.localAudioRemoved))return;
    try {
      const blob=log?await readEventLog(s.owner,s.id):await readAudio(s.owner,s.id);
      if(currentOwner()!==s.owner)return;
      download(blob,filename(s)+(log?"-activity.json":"."+recordingExtension(s.mimeType)));
    }catch(e){setError(errorText(e));}
  };
  const recover=async(s:RehearsalSession)=>{
    if(currentOwner()!==s.owner||active.current?.session.id===s.id)return;
    if(!confirm("Only recover if this recording is no longer running in another tab. The audio container may require repair. Continue?"))return;
    try{
      await putSession({...s,state:"interrupted",endedAt:Date.now(),error:"Recovered incomplete recording."});
      await refresh(s.owner);
    }catch(e){setError(errorText(e));}
  };
  const activeNow=phase==="recording"||phase==="paused"||phase==="stopping";
  const localRows=owner?sessions.filter(s=>s.owner===owner):[];
  const syncedRows=owner&&catalog?.owner===owner?catalog.rows:[];
  const localIds=new Set(localRows.map(s=>s.id));
  const syncedIds=new Set(syncedRows.map(s=>s.id));
  const rows=[...localRows.map(s=>syncedIds.has(s.id)&&!s.reportSynced?{...s,reportSynced:true}:s),...syncedRows.filter(s=>!localIds.has(s.id))].sort((a,b)=>b.startedAt-a.startedAt);
  const groups = new Map<string,RehearsalSession[]>();
  for (const row of rows) {
    const key = row.rehearsalId ?? row.id;
    const group = groups.get(key) ?? [];
    group.unshift(row);
    groups.set(key,group);
  }
  const siblingTakes=review?.session.rehearsalId
    ? (groups.get(review.session.rehearsalId)??[]).filter(s=>s.bytes>0&&s.state!=="recording") : [];
  if(!owner&&!activeNow)return null;
  const enterReview=(session:RehearsalSession,atMs=0)=>{
    if(currentOwner()!==session.owner || phase!=="idle")return;
    setReview({session,atMs});
    setResumeReview(null);
    setOpen(false);
  };
  const showReview=review&&review.session.owner===owner&&phase==="idle";
  const shareTakes=showReview&&!review.combined?(groups.get(review.session.rehearsalId??review.session.id)??[]).filter(s=>s.reportSynced&&s.bytes>0&&s.state!=="recording"):[];

  return (<>
    {showReview&&<RehearsalReview key={review.session.id+":"+review.atMs} session={review.session} initialMs={review.atMs} combined={review.combined}
      onRemoveLocal={review.session.syncedEventsBytes?undefined:async()=>{
        const s=review.session;
        if(currentOwner()!==s.owner||active.current||starting.current)throw new Error("This recording is no longer available.");
        await discardBackedUpAudio(s.owner,s.id);
        if(currentOwner()!==s.owner)return;
        setReview(value=>value?.session.id===s.id?{...value,session:{...value.session,chunks:0,localAudioRemoved:true}}:value);
        await refresh(s.owner);
      }}
      sharing={shareTakes.length>0&&shareTakes.length<=8?(duration,peaks)=>{
        const take=shareTakes.findIndex(s=>s.id===review.session.id);
        const aggregate=take>=0&&peaks?shareWaveform(peaks,duration):undefined;
        return <RehearsalShare takes={shareTakes} waveform={aggregate?{take,...aggregate}:undefined}/>;
      }:undefined}
      takeNavigation={siblingTakes.length>1?<nav aria-label="Full rehearsal takes" className="flex flex-wrap gap-2">
        {siblingTakes.map((take,i)=><button type="button" key={take.id} aria-current={take.id===review.session.id?"true":undefined}
          className={control+(take.id===review.session.id?" bg-blue-700 text-white":" border text-blue-700")}
          onClick={()=>enterReview(take)}>Full Take {i+1}</button>)}
      </nav>:undefined}
      close={()=>{setReview(null);setOpen(true);}} onOpen={enterReview}
      onJump={(atMs)=>{setReview(null);setOpen(false);setResumeReview({...review,atMs});}}/>}
    <div className="print-hide pointer-events-none fixed z-[65] top-[calc(3rem+env(safe-area-inset-top))] left-[max(0.75rem,env(safe-area-inset-left))] flex max-w-[min(22rem,calc(100vw-2rem))] flex-col items-start">
      {!activeNow&&captureFailed&&!open&&<div role="alert" className="mb-2 rounded-lg bg-amber-100 border-2 border-amber-600 px-3 py-2 text-sm font-semibold text-amber-950">Recording interrupted · check saved take</div>}
      {activeNow&&(captureWarning||channelWarning)&&<div role="alert" className="mb-2 max-w-[min(22rem,calc(100vw-2rem))] rounded-lg border-2 border-amber-600 bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950 shadow-lg">
        {captureWarning&&<div>{captureWarning}</div>}{channelWarning&&<div>{channelWarning}</div>}
      </div>}
      {/* Non-warning microphone diagnostics are available in the
          recorder panel; keep the chart and navigation unobstructed. */}
    </div>
    {/* In Edit, leave the feedback button below this launcher. In Perform,
        leave the recorder dock above it and the pager below. On narrow
        screens stack the clock above the centered auto-scroll control. */}
    <div className={`print-hide fixed right-[max(0.75rem,env(safe-area-inset-right))] z-[60] flex flex-col items-end ${performMode
      ? "bottom-[calc(8.5rem+env(safe-area-inset-bottom))] sm:bottom-[calc(4rem+env(safe-area-inset-bottom))]"
      : "bottom-[calc(6rem+env(safe-area-inset-bottom))]"}`}>
      {open&&(
        <section id="rehearsal-recorder-panel" aria-label="Rehearsal recorder" className="mb-2 w-[min(440px,calc(100dvw-max(0.75rem,env(safe-area-inset-left))-max(0.75rem,env(safe-area-inset-right))))] max-h-[min(65dvh,calc(100dvh-10rem-env(safe-area-inset-bottom)-env(safe-area-inset-top)))] overflow-y-auto bg-white text-gray-900 shadow-2xl border border-gray-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Rehearsal recorder</h2><button className={control} onClick={()=>{setOpen(false);setReview(null);}}>Close</button></div>
          {phase==="idle"&&<>
            <p className="text-sm text-gray-600">No chart needed. Charts saves the take on this device. Keep Charts open and the screen unlocked.</p>
            <label className="block text-sm font-medium">Planned setlist
              <select value={planKey} onChange={e=>setPlanKey(e.target.value)} className="mt-1 min-h-11 w-full rounded border border-gray-300 bg-white px-2">
                <option value="">No setlist</option>
                {plans.map(({key,plan})=><option key={key} value={key}>{plan.title} ({plan.songs.length} songs)</option>)}
              </select>
              <span className="block text-xs font-normal text-gray-600">Optional for a new rehearsal. Saves the order as planned, not as songs played.</span>
            </label>
            <div className="flex flex-wrap items-end gap-1.5">
              <label className="min-w-32 flex-1 text-sm font-medium">Microphone
                <select value={input?.id??""} onChange={e=>{setInput(inputs.find(d=>d.id===e.target.value));invalidateInput();}}
                  disabled={inputSetup} className="mt-1 min-h-11 w-full rounded border border-gray-300 bg-white px-2">
                  <option value="">System default</option>
                  {input&&!inputs.some(d=>d.id===input.id)&&<option value={input.id}>{input.label} (unavailable)</option>}
                  {inputs.map(d=><option key={d.id} value={d.id}>{d.label}</option>)}
                </select>
              </label>
              <button type="button" className={control+" border border-gray-300"} disabled={inputSetup||combinedBusy}
                onClick={()=>void chooseMicrophone()}>{inputSetup&&!testBusy?"Getting microphones…":inputs.length?"Refresh microphones":"Choose microphone"}</button>
            </div>
            <fieldset className="rounded-lg border border-gray-200 px-3 pb-2">
              <legend className="px-1 text-sm font-medium">Before you start</legend>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Everyone agrees to record, including conversation (required)
              </label>
            <label className="flex items-center gap-2 min-h-11 text-sm"><input type="checkbox" checked={logActivity} onChange={e=>setLogActivity(e.target.checked)}/> Record chart activity for later alignment</label>
            <label className="flex items-center gap-2 min-h-11 text-sm"><input type="checkbox" checked={keepAwake} onChange={e=>setKeepAwake(e.target.checked)}/> Keep screen awake (if supported)</label>
            </fieldset>
            <fieldset className="rounded-lg border border-gray-200 px-3 pb-2 space-y-1">
              <legend className="px-1 text-sm font-medium">Audio input format</legend>
              <label className="block text-sm font-medium">Recording mode
                <select value={inputMode} onChange={e=>{setInputMode(e.target.value as RehearsalInputMode);invalidateInput();}}
                  disabled={inputSetup} className="mt-1 min-h-11 w-full rounded border border-gray-300 bg-white px-2">
                  <option value="mono">Native mono (recommended)</option>
                  <option value="stereo">Native stereo</option>
                  <option value="center-left">Center left input (processed)</option>
                  <option value="center-right">Center right input (processed)</option>
                </select>
              </label>
              <p className="text-xs text-gray-600">{inputMode==="mono"?"Request one centered channel directly from the browser. Test the encoded result, especially on iPad: browsers may ignore channel requests.":inputMode==="stereo"?"Requires a successful two-channel test clip, or explicit unverified-input override. Move sound from left to right during the test.":"Fallback only: duplicate the selected input channel to both sides. Requires a successful test each time the input changes. Native capture is preferable for long recordings."}</p>
              <button type="button" className={control+" border border-gray-300 disabled:opacity-50"} disabled={!consent||inputSetup||combinedBusy} onClick={()=>void testMicrophone()}>{testBusy?"Testing… speak or tap each side":"Test microphone (3 seconds)"}</button>
              <p className="text-xs text-gray-600">The test records and checks a short clip on this device, then discards it. It does not save or upload a take. Consent is required.</p>
              {!checkedInput&&!testBusy&&<p className="text-xs font-medium text-amber-800">Encoded input not yet tested.</p>}
              {checkedInput?.check&&<p role="status" className={"text-sm "+(testPassed?"text-green-800":"text-amber-800")}>{describeInputCheck(checkedInput.check)}</p>}
              {checkedInput?.error&&<p role="alert" className="text-sm text-amber-800">Test unavailable: {checkedInput.error}</p>}
              {!testPassed&&(inputMode==="stereo"||checkedInput&&inputMode==="mono")&&<label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={allowUnverified} onChange={e=>setAllowUnverified(e.target.checked)}/> Record native input anyway (audio format unverified; may need centering later)
              </label>}
            </fieldset>
            {continuingId&&<button className={control+" bg-red-600 text-white w-full disabled:opacity-50"} disabled={!consent||combinedBusy||inputSetup||!inputReady}
              onClick={()=>void start(continuingId)}>Start another take in this rehearsal</button>}
            <button className={control+(continuingId?" border":" bg-red-600 text-white")+" w-full disabled:opacity-50"} disabled={!consent||combinedBusy||inputSetup||!inputReady} onClick={()=>void start()}>● {continuingId?"Start a new rehearsal":"Start rehearsal"}</button>
          </>}
          {activeNow&&<p className="text-xs text-gray-600">{channelInfo} {channelSignal}</p>}
          {activeNow&&<div className="flex flex-wrap gap-2"><button className={control+" bg-gray-100"} disabled={phase==="stopping"} onClick={togglePause}>{phase==="paused"?"Resume":"Pause"}</button><button className={control+" bg-red-600 text-white"} disabled={phase==="stopping"} onClick={stop}>Stop &amp; save</button><button className={control+" bg-gray-100"} disabled={phase!=="recording"} onClick={()=>void mark().then(saved=>{if(saved)setNotice("Spot marked.");})}>Mark this spot</button><button className={control+" bg-gray-100"} disabled={phase!=="recording"} aria-pressed={outsideChart} onClick={toggleOutsideChart}>{outsideChart?"Back in Charts":"Using outside chart"}</button></div>}
          {combinedBusy&&<p role="status" className="text-sm">Opening private rehearsal report…</p>}
          {recentCombined&&owner&&phase==="idle"&&<button className={control+" border border-gray-200 text-blue-700"} disabled={combinedBusy} onClick={()=>void openCombined(owner,recentCombined)}>Open combined rehearsal report</button>}
          {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
          {notice&&<p role="status" className="text-sm text-gray-600">{notice}</p>}
          <h3 className="border-t border-gray-200 pt-2 text-sm font-medium">Rehearsal reports and recordings</h3>
          {REHEARSAL_CLOUD_ENABLED&&catalogStatus?.owner===owner&&catalogStatus?.error&&<p className="text-xs text-amber-800">Synced reports unavailable. Recordings on this device are still shown.</p>}
          {REHEARSAL_CLOUD_ENABLED&&rows.some(s=>s.cloud!=="saved"&&s.bytes>0)&&<p className="text-xs text-gray-600">Back up manually on Wi-Fi to avoid using cellular data.</p>}
          {!rows.length&&<p className="text-xs text-gray-500">Your recordings will appear here. Export originals to Files for a durable backup.</p>}
          {[...groups].map(([key,takes])=>{
            const playable=takes.find(s=>s.state!=="recording"&&s.bytes>0);
            return <div key={key} className="border rounded-lg p-2">
              <div className="text-sm font-medium">{new Date(takes[0].startedAt).toLocaleString()} · {takes.length} {takes.length===1?"take":"takes"}</div>
              {playable&&<button className={control+" text-blue-700"} onClick={()=>enterReview(playable)}>Rehearsal report</button>}
              {phase==="idle"&&playable?.rehearsalId&&key!==continuingId&&<button className={control+" text-blue-700"} onClick={()=>{
                const account=currentOwner();if(account!==playable.owner)return;
                setCurrentRehearsal({owner:account,id:key});setConsent(false);
                document.querySelector("#rehearsal-recorder-panel")?.scrollTo(0,0);
              }}>Continue this rehearsal</button>}
              {takes.map((s,i)=><div key={s.id} className="border-t py-1">
                <div className="text-xs text-gray-600">Take {i+1} · {(s.bytes/1e6).toFixed(1)} MB · {s.state==="recording"?"Unfinished":s.syncedEventsBytes?"Synced report":s.localAudioRemoved?"Device audio removed":"Saved on this device"}{uploading===s.id?" · Uploading…":s.reportSynced?" · Private report ready":s.cloud==="saved"?" · Backed up to S3":" · Not backed up"}</div>
                {s.state==="interrupted"&&<div className="text-xs font-medium text-amber-800">Partial or interrupted take</div>}
                {s.captureHealth&&<div className="text-xs text-gray-600">{captureChannelText(s.captureHealth.reportedChannels,s.captureHealth.inputMode,s.captureHealth.inputTest)} Last saved chunk received at rehearsal clock {elapsedLabel(s.captureHealth.lastCommittedMs??0)} (not measured audio duration).</div>}
                {s.captureHealth?.channelWarning&&<div className="text-xs text-amber-700">{s.captureHealth.channelWarning}</div>}
                {s.error&&<div className="text-xs text-amber-700">{s.error}</div>}
                {s.state==="recording"&&s.id!==active.current?.session.id&&<button className={control+" text-amber-700"} onClick={()=>void recover(s)}>Recover</button>}
                {s.state!=="recording"&&s.bytes>0&&<div className="flex flex-wrap">
                  {!s.localAudioRemoved&&<button className={control+" text-blue-700"} onClick={()=>void exportFile(s,false)}>Export audio</button>}
                  {!s.syncedEventsBytes&&<button className={control+" text-blue-700"} onClick={()=>void exportFile(s,true)}>Export activity log</button>}
                  {REHEARSAL_CLOUD_ENABLED&&!s.reportSynced&&<button className={control+" text-blue-700 disabled:opacity-40"} title="Use Wi-Fi to avoid cellular data" disabled={!!uploading||phase!=="idle"} onClick={()=>void syncPending(s.owner,s.id)}>{s.cloud==="saved"?"Sync report (no re-upload)":"Back up now"}</button>}
                </div>}
              </div>)}
            </div>;
          })}
        </section>
      )}
      <div className="flex items-center justify-end gap-2">
        {resumeReview?.session.owner===owner&&phase==="idle"&&<button type="button" className={control+" bg-blue-700 text-white shadow-lg"} onClick={()=>{setReview(resumeReview);setResumeReview(null);}}>Back to rehearsal report</button>}
        <button type="button" aria-label="Rehearsal recorder" aria-expanded={open} aria-controls={open?"rehearsal-recorder-panel":undefined}
          className={"min-h-11 rounded-full px-4 text-sm font-medium whitespace-nowrap shadow-lg focus-visible:ring-2 focus-visible:ring-blue-500 "+(activeNow?(captureWarning?"bg-amber-800 text-white":"bg-red-600 text-white"):"bg-gray-900 text-white")} onClick={()=>setOpen(v=>!v)}>
          {activeNow?(phase==="paused"?"Paused ":captureWarning?"⚠ Check audio · ":"● Rehearsal clock ")+elapsedLabel(elapsed):phase==="starting"?"Starting…":"● Rehearsal"}{uploading?" · Backing up":""}
        </button>
      </div>
    </div>
  </>);
}
