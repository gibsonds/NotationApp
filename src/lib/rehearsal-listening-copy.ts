import {MAX_REHEARSAL_BYTES,type RehearsalSession} from "./rehearsal-recording";

export const MAX_COPY_DURATION_MS=86_400_000;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export type ListeningCopy={session:RehearsalSession;audio:Blob;durationMs:number;name:string};

/** Check the actual local media before any backup or share request. */
export async function inspectListeningCopy(file:File):Promise<{audio:Blob;durationMs:number}>{
  if(!/\.m4a$/i.test(file.name)||!file.size||file.size>MAX_REHEARSAL_BYTES)
    throw new Error("Choose a nonempty M4A audio file, up to 512 MiB.");
  const header=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if(header.length<12||String.fromCharCode(...header.subarray(4,8))!=="ftyp")
    throw new Error("This file is not an M4A audio container.");
  const audio=new Blob([file],{type:"audio/mp4"});
  const url=URL.createObjectURL(audio);
  const player=document.createElement("audio");
  try{
    const seconds=await new Promise<number>((resolve,reject)=>{
      const timer=window.setTimeout(()=>finish(new Error("Could not read the listening copy duration.")),15000);
      const finish=(error?:Error)=>{
        window.clearTimeout(timer);player.onloadedmetadata=null;player.onerror=null;
        if(error)reject(error);else resolve(player.duration);
      };
      player.preload="metadata";
      player.onloadedmetadata=()=>finish();
      player.onerror=()=>finish(new Error("This listening copy could not be played. Export it as M4A/AAC."));
      player.src=url;
    });
    const durationMs=Math.round(seconds*1000);
    if(!Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>MAX_COPY_DURATION_MS)
      throw new Error("The M4A audio must have a known duration below 24 hours.");
    return {audio,durationMs};
  }finally{
    player.removeAttribute("src");
    player.load();
    URL.revokeObjectURL(url);
  }
}

/** A new rehearsal group, never another take appended to the original group.
 * The original S3 key/receipt and prior share token must not be mutated. */
export function makeListeningCopy(source:RehearsalSession,id:string,audio:Blob,durationMs:number,name:string):ListeningCopy {
  if(!uuid.test(id)||id===source.id||id===source.rehearsalId||!source.reportSynced||
     !source.owner.startsWith("account:")||!Number.isSafeInteger(source.startedAt)||source.startedAt<=0||
     !Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>MAX_COPY_DURATION_MS||
     audio.type!=="audio/mp4"||!audio.size||audio.size>MAX_REHEARSAL_BYTES)
    throw new Error("Listening copy is not valid for this rehearsal.");
  return {session:{id,owner:source.owner,rehearsalId:id,startedAt:source.startedAt,
    endedAt:source.startedAt+durationMs,mimeType:"audio/mp4",bytes:audio.size,bitrate:0,state:"complete",
    chunks:0,autoBackup:false,localAudioRemoved:true},audio,durationMs,name};
}
