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
