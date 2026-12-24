import type {RehearsalPeaks} from "./rehearsal-peaks";

export type SharedCueKind="chart"|"spoken"|"pick";
export const sharedCueLabels:Record<SharedCueKind,string>={
  chart:"Chart timeline",spoken:"Spoken comments",pick:"Listening picks",
};
const prefix=/^(chart(?: opened| timeline)?|song(?: chart)?|spoken(?: comment)?|comment|discussion|band note|(?:listening )?pick|highlight):\s*/i;
export function cueDisplay(label:string,kind?:SharedCueKind){
  const match=prefix.exec(label);
  const text=match?label.slice(match[0].length).trim()||label:label;
  const tag=match?.[1].toLowerCase();
  const inferred=tag?.startsWith("chart")||tag?.startsWith("song")||
    /\bchart (?:opened(?: briefly)?|reopened)$/i.test(label)?"chart":
    tag?.startsWith("spoken")||tag==="comment"||tag==="discussion"||tag==="band note"?"spoken":"pick";
  return {kind:(kind??inferred) as SharedCueKind,label:text};
}
export type SharedCue={take:number;ms:number;label:string;kind:SharedCueKind};
export function parseSharedCues(input:string,takeCount:number,durationMs?:number):SharedCue[]{
  const rows=input.split("\n").map(s=>s.trim()).filter(Boolean);
  if(rows.length>40)throw new Error("Add up to 40 timestamps.");
  return rows.map((line,i)=>{
    const match=/^(\d+)\s*\|\s*(\d{1,4}):(\d{2})\s*\|\s*(.{1,160})$/.exec(line);
    if(!match||Number(match[3])>59)throw new Error("Line "+(i+1)+": use take | minutes:seconds | label.");
    const take=Number(match[1])-1,ms=(Number(match[2])*60+Number(match[3]))*1000,label=match[4].trim();
    if(take<0||take>=takeCount||ms>86_400_000||!label||/[\u0000-\u001f\u007f]/.test(label))
      throw new Error("Line "+(i+1)+": choose a valid timestamp and take.");
    if(durationMs!==undefined&&ms>=durationMs)throw new Error("Line "+(i+1)+": timestamp is at or after the listening copy ends.");
    return {take,ms,...cueDisplay(label)};
  });
}
export type SharedWaveform={bucketMs:number;peaks:number[];audioDurationMs:number};
/** Collapse recorded audio levels, never samples. Null/unobserved buckets
 * remain distinguishable unless a measured value covers the output bin. */
export function shareWaveform(source:RehearsalPeaks,duration:number):SharedWaveform|undefined{
  const audioDurationMs=Math.round(duration);
  if(!Number.isSafeInteger(audioDurationMs)||audioDurationMs<1||audioDurationMs>86_400_000||
     !Number.isSafeInteger(source.bucketMs)||source.bucketMs<1||source.bucketMs>86_400_000)return;
  const existing=Math.min(source.peaks.length,Math.ceil(audioDurationMs/source.bucketMs));
  if(existing<1)return;
  const stride=Math.ceil(existing/512);
  const peaks=[];
  for(let from=0;from<existing;from+=stride){
    const values=source.peaks.slice(from,Math.min(existing,from+stride))
      .filter((v):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1);
    peaks.push(values.length?Math.round(Math.max(...values)*255):-1);
  }
  if(!peaks.some(p=>p>=0))return;
  return {bucketMs:source.bucketMs*stride,peaks,audioDurationMs};
}
