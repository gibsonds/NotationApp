// The native MediaRecorder path is preferred. A browser's reported track
// settings (including channelCount) do not prove the encoded file's channels.
import {chooseRecordingMime} from "./rehearsal-recording";
import type {RehearsalInputMode} from "./rehearsal-input";

export type InputCheckKind="quiet"|"mono"|"dual-mono"|"stereo"|"left-only"|"right-only"|"unsupported";
export type InputCheck={kind:InputCheckKind;channels:number;leftDb:number;rightDb?:number};
const MIN_SIGNAL=.003; // ~-50 dBFS RMS; do not diagnose a quiet room.
const MAX_IMBALANCE=100; // 40 dB
const db=(n:number)=>Math.round(20*Math.log10(Math.max(n,1e-9)));

/** Measure the decoded test clip, not getSettings() or a WebAudio input meter. */
export function inspectRecordedChannels(audio:{numberOfChannels:number;length:number;getChannelData:(i:number)=>ArrayLike<number>}):InputCheck {
  const n=audio.length,channels=audio.numberOfChannels;
  if(!n||!channels||channels>2)return {kind:"unsupported",channels,leftDb:-180};
  const l=audio.getChannelData(0),r=channels===2?audio.getChannelData(1):undefined;
  let sumL=0,sumR=0,sumDiff=0;
  for(let i=0;i<n;i++){
    const a=l[i],b=r?.[i]??0;
    sumL+=a*a;sumR+=b*b;sumDiff+=(a-b)*(a-b);
  }
  const left=Math.sqrt(sumL/n),right=Math.sqrt(sumR/n),difference=Math.sqrt(sumDiff/n);
  const levels={channels,leftDb:db(left),...(r?{rightDb:db(right)}:{})};
  if(Math.max(left,right)<MIN_SIGNAL)return {...levels,kind:"quiet"};
  if(!r)return {...levels,kind:"mono"};
  if(right<Math.max(left/MAX_IMBALANCE,MIN_SIGNAL))return {...levels,kind:"left-only"};
  if(left<Math.max(right/MAX_IMBALANCE,MIN_SIGNAL))return {...levels,kind:"right-only"};
  // Two populated channels are not necessarily genuine stereo. Lossy
  // encoding may give tiny differences between copies of a mono signal.
  return {...levels,kind:difference<Math.max(left,right)*.03?"dual-mono":"stereo"};
}
export function checkMatchesMode(check:InputCheck|undefined,mode:RehearsalInputMode){
  return Boolean(check&&(mode==="stereo"?check.kind==="stereo":check.kind==="mono"||check.kind==="dual-mono"));
}
export function describeInputCheck(check:InputCheck) {
  const levels=check.channels===1?`Mono: ${check.leftDb} dBFS RMS.`:`L: ${check.leftDb} dBFS RMS · R: ${check.rightDb??"unknown"} dBFS RMS.`;
  const verdict={
    quiet:"No meaningful signal. Play or tap each side, then test again.",
    mono:"Test recording is mono; it plays centered.",
    "dual-mono":"Both encoded channels contain the same signal (centered mono).",
    stereo:"Two different encoded channels have signal. This verifies the clip, not the number of physical microphones.",
    "left-only":"Test recording has signal only on the left. Try Center left input and retest, or select another microphone.",
    "right-only":"Test recording has signal only on the right. Try Center right input and retest, or select another microphone.",
    unsupported:"Could not verify a mono or two-channel recording.",
  }[check.kind];
  return `${verdict} ${levels}`;
}

export type PreparedInput={stream:MediaStream;close:()=>void;running:()=>boolean};
const bound=<T>(promise:Promise<T>,ms:number,message:string)=>new Promise<T>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error(message)),ms);
  promise.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
});

/** Native mode never routes through WebAudio. Centering is an explicit,
 * preflight-tested fallback: copy just the chosen input channel to L and R.
 * Never change the routing midway through a take, nor overwrite saved audio. */
export async function prepareRecordingInput(raw:MediaStream,mode:RehearsalInputMode):Promise<PreparedInput> {
  if(mode==="mono"||mode==="stereo")return {stream:raw,close:()=>{},running:()=>true};
  if(typeof AudioContext==="undefined")throw new Error("This browser cannot center the input while recording. Choose native mono.");
  const ctx=new AudioContext();
  let source:MediaStreamAudioSourceNode|undefined,splitter:ChannelSplitterNode|undefined,merger:ChannelMergerNode|undefined,destination:MediaStreamAudioDestinationNode|undefined;
  let closed=false;
  const close=()=>{
    if(closed)return;closed=true;
    try{source?.disconnect();splitter?.disconnect();merger?.disconnect();}catch{/* nodes might already be disconnected */}
    destination?.stream.getTracks().forEach(t=>t.stop());
    if(ctx.state!=="closed")void ctx.close().catch(()=>{});
  };
  try {
    source=ctx.createMediaStreamSource(raw);
    splitter=ctx.createChannelSplitter(2);
    merger=ctx.createChannelMerger(2);
    destination=ctx.createMediaStreamDestination();
    source.connect(splitter);
    const channel=mode==="center-right"?1:0;
    splitter.connect(merger,channel,0);
    splitter.connect(merger,channel,1);
    merger.connect(destination); // NOT connected to speakers.
    if(ctx.state!=="running")await bound(ctx.resume(),4000,"Audio processing did not start. Try native mono instead.");
    if(ctx.state!=="running")throw new Error("Audio processing is suspended. Try native mono instead.");
    return {stream:destination.stream,close,running:()=>ctx.state==="running"};
  }catch(e){close();throw e;}
}

/** Explicit consented three-second local test, discarded on completion. No
 * rehearsal, storage write, upload, monitoring output, or share is created. */
export async function checkRecordedInput(stream:MediaStream,ms=3000):Promise<InputCheck>{
  const mime=chooseRecordingMime(m=>MediaRecorder.isTypeSupported(m));
  const recorder=new MediaRecorder(stream,{audioBitsPerSecond:160000,...(mime?{mimeType:mime}:{})});
  const parts:Blob[]=[];
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const capture=new Promise<Blob>((resolve,reject)=>{
      recorder.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
      recorder.onerror=()=>reject(new Error("Recorder could not make a test clip."));
      recorder.onstop=()=>resolve(new Blob(parts,{type:recorder.mimeType}));
      recorder.start();
      timer=setTimeout(()=>{try{if(recorder.state!=="inactive")recorder.stop();}catch(e){reject(e);}},ms);
    });
    const clip=await bound(capture,ms+5000,"No test audio received. Keep Charts in the foreground and retry.");
    if(!clip.size)throw new Error("No test audio received. Check microphone permissions.");
    const ctx=new AudioContext();
    try{
      const audio=await bound(ctx.decodeAudioData(await clip.arrayBuffer()),6000,"Unable to verify the test recording.");
      return inspectRecordedChannels(audio);
    }finally{if(ctx.state!=="closed")void ctx.close().catch(()=>{});}
  }finally{
    if(timer!==undefined)clearTimeout(timer);
    recorder.ondataavailable=null;recorder.onerror=null;recorder.onstop=null;
    try{if(recorder.state!=="inactive")recorder.stop();}catch{/* raw tracks are released by caller */}
  }
}
