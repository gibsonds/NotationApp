import {requestedInputChannels,type RehearsalInputMode} from "./rehearsal-input";
import type {InputCheckKind} from "./rehearsal-input-check";
// Health is measured against actual chunks and commits, not the rehearsal clock.
// MediaRecorder's timeslice is advisory: use a generous foreground timeout.
export const CHUNK_INTERVAL_MS=5000;
export const STALL_MS=35000;
export const WARNING_MS=20000;
export const FOREGROUND_GRACE_MS=15000;
export type CaptureHealth={requestedChannels:number;inputMode?:RehearsalInputMode;inputTest?:InputCheckKind;reportedChannels?:number;lastReceivedMs?:number;lastCommittedMs?:number;lastMeterMs?:number;warning?:string;channelWarning?:string};
export function createCaptureHealth(reportedChannels:number|undefined,now:number,mode:RehearsalInputMode="stereo",inputTest?:InputCheckKind) {
  const health:CaptureHealth={requestedChannels:requestedInputChannels(mode),inputMode:mode,...(inputTest?{inputTest}:{}),...(reportedChannels?{reportedChannels}:{})};
  const expectTwo=mode!=="mono"||reportedChannels===2;
  const observeTwo=mode.startsWith("center-")||reportedChannels!==1;
  let received=now,committed=now,meter=now,foreground=now,paused=false,hidden=false,pending=0;
  let warning="",channelWarning="",side=0,sideSince=now,lastSample=now,channelSampled=false,leftSeen=-Infinity,rightSeen=-Infinity;
  return {
    received(now:number,elapsed:number){received=now;pending++;health.lastReceivedMs=Math.round(elapsed);},
    committed(now:number,elapsed:number){committed=now;pending=Math.max(0,pending-1);health.lastCommittedMs=Math.round(elapsed);},
    meter(now:number,elapsed:number,peaks?:[number,number]){
      meter=now;health.lastMeterMs=Math.round(elapsed);
      if(!peaks||paused||hidden)return;
      const [left,right]=peaks;
      channelSampled=true;if(left>=.01)leftSeen=now;if(right>=.01)rightSeen=now;
      const next=Math.max(left,right)>=.01&&Math.min(left,right)<Math.max(left,right)/100?(left>right?2:1):0;
      if(now-lastSample>1500||next!==side){side=next;sideSince=now;}
      lastSample=now;
      // A stereo input must exhibit a pronounced imbalance throughout 5 seconds
      // of sound, not merely one silent frame or a quiet room.
      channelWarning=expectTwo&&observeTwo&&side&&now-sideSince>=5000?`Input channel ${side} has very little signal; check the microphone/input routing.`:"";
      if(channelWarning)health.channelWarning=channelWarning;
    },
    pause(now:number){paused=true;channelWarning="";side=0;sideSince=now;leftSeen=rightSeen=-Infinity;},
    resume(now:number){paused=false;received=now;committed=now;meter=now;foreground=now;side=0;sideSince=now;},
    visibility(now:number,value:boolean){hidden=value;if(!value){foreground=now;side=0;sideSince=now;channelWarning="";}},
    check(now:number,muted:boolean,meterAvailable:boolean) {
      if(paused)return {warning:"",fatal:false,channelWarning:"",signal:"Paused"};
      const receiptAge=now-received,commitAge=pending?now-committed:0;
      const stale=receiptAge>=WARNING_MS||commitAge>=WARNING_MS;
      const fatal=!hidden&&now-foreground>=FOREGROUND_GRACE_MS&&(receiptAge>=STALL_MS||commitAge>=STALL_MS);
      warning=hidden?"Charts is in the background. Audio capture is not guaranteed; keep the screen unlocked."
        :fatal?commitAge>=STALL_MS?"Audio stopped saving to this device.":"Audio capture stopped delivering chunks."
        :muted?"Microphone is muted or interrupted.":stale?"Waiting for audio chunks. Check that the microphone is still recording."
        :meterAvailable&&now-meter>=WARNING_MS?"Audio level meter has stopped updating. Check input.":"";
      if(fatal)health.warning=warning;
      const signal=observeTwo&&(expectTwo||channelSampled)?(channelSampled&&now-lastSample<1500?(`L: ${now-leftSeen<5000?"signal":"no recent signal"} · R: ${now-rightSeen<5000?"signal":"no recent signal"}`):"Channel levels unverified"):"";
      return {warning,fatal,channelWarning,signal};
    },
    snapshot():CaptureHealth {return {...health};},
  };
}
export function captureChannelText(reported?:number,mode:RehearsalInputMode="stereo",inputTest?:InputCheckKind) {
  const request=mode==="mono"?"Requested native mono (1 channel)":mode==="stereo"?"Requested stereo (2 channels)":`Center ${mode==="center-left"?"left":"right"} input (processed fallback)`;
  const evidence=inputTest?` Prior test clip: ${inputTest}; actual take is not yet verified.`:"";
  return `${request} · Browser ${mode.startsWith("center-")?"source ":""}reports ${reported===1?"mono (1 channel)":reported===2?"stereo (2 channels)":reported?`${reported} channels`:"unknown channel count"}. Physical microphone count cannot be verified by Charts.${evidence}`;
}
export function captureDurationMismatch(clockMs:number,mediaMs:number) {
  return Number.isFinite(clockMs)&&Number.isFinite(mediaMs)&&mediaMs>0&&clockMs-mediaMs>15000;
}
