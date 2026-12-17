import type { RehearsalEvent } from "./rehearsal-recording";

export type ReviewSpan = { startMs: number; endMs: number; title: string; chartId?: string; bookId?: string; setlist?: boolean };
export type ReviewNote = { atMs: number; category: "Change" | "Work on" | "App feedback" | "Spoken comment"; text: string };
type RecordedEvent = Pick<RehearsalEvent,"seq"|"kind"|"elapsedMs"|"chartId"|"title"|"bookId"|"sectionId"|"sectionLabel">;

// Navigation establishes what was visible, not what was actually played.
// Prefer the second event when the store updates the chart and ID in sequence.
export function rehearsalTimeline(events: RecordedEvent[], durationMs: number) {
  const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  const sorted = events.filter(e=>Number.isFinite(e.elapsedMs) && e.elapsedMs>=0 && e.elapsedMs<=duration)
    .sort((a,b)=>a.elapsedMs-b.elapsedMs||a.seq-b.seq);
  const boundaries: RecordedEvent[] = [];
  const outsideCharts: {startMs:number;endMs:number}[]=[];
  let outsideStart:number|undefined;
  for (const e of sorted) {
    if(e.kind==="outside-chart"){
      if(outsideStart===undefined){outsideStart=e.elapsedMs;boundaries.push(e);}
      continue;
    }
    if(e.kind==="back-in-charts"){
      if(outsideStart!==undefined){
        if(e.elapsedMs>outsideStart)outsideCharts.push({startMs:outsideStart,endMs:e.elapsedMs});
        outsideStart=undefined;
        boundaries.push(e);
      }
      continue;
    }
    // Even if a producer accidentally emits chart data while outside, it
    // cannot reopen a labelled span before the explicit return event.
    if(outsideStart!==undefined||e.kind!=="chart" || !e.title?.trim())continue;
    const last=boundaries.at(-1);
    if(last?.kind==="chart" && last.title===e.title && last.bookId===e.bookId && e.elapsedMs-last.elapsedMs<=250) {
      boundaries[boundaries.length-1]={...e,elapsedMs:last.elapsedMs};
    } else if(last?.kind!=="chart" || last.title!==e.title || last.chartId!==e.chartId || last.bookId!==e.bookId) {
      boundaries.push(e);
    }
  }
  if(outsideStart!==undefined&&duration>outsideStart)outsideCharts.push({startMs:outsideStart,endMs:duration});
  const spans: ReviewSpan[] = boundaries.flatMap((e,i)=>{
    if(e.kind!=="chart")return [];
    const end=boundaries[i+1]?.elapsedMs??duration;
    return end>e.elapsedMs ? [{title:e.title!,chartId:e.chartId,bookId:e.bookId,setlist:/\bset[ -]?list$/i.test(e.title!.trim()),startMs:e.elapsedMs,endMs:end}] : [];
  });
  const songs = new Map<string,{title:string;ms:number; spans:ReviewSpan[]}>();
  for (const span of spans) {
    if(span.setlist)continue;
    const key=JSON.stringify([span.bookId,span.chartId??span.title]);
    const s=songs.get(key)??{title:span.title,ms:0,spans:[]};
    s.ms+=span.endMs-span.startMs;
    s.spans.push(span);
    songs.set(key,s);
  }
  return {spans,outsideCharts,songs:[...songs.values()],markers:sorted.filter(e=>e.kind==="marker")};
}
// Section cues are navigation evidence, never timing derived from the audio.
export function rehearsalSectionAt(events: RecordedEvent[], span: ReviewSpan, atMs: number) {
  if(!span.chartId || !Number.isFinite(atMs) || atMs<span.startMs || atMs>=span.endMs)return undefined;
  const linked=events.filter(e=>e.chartId===span.chartId && e.bookId===span.bookId && e.sectionId &&
    e.elapsedMs>=span.startMs && e.elapsedMs<span.endMs);
  const marker=linked.filter(e=>e.kind==="marker" && Math.abs(e.elapsedMs-atMs)<=1200)
    .sort((a,b)=>Math.abs(a.elapsedMs-atMs)-Math.abs(b.elapsedMs-atMs))[0];
  if(marker)return marker;
  return linked.filter(e=>e.kind==="scroll" && e.elapsedMs<=atMs)
    .sort((a,b)=>b.elapsedMs-a.elapsedMs||b.seq-a.seq)[0];
}

export function reviewTime(ms:number) {
  const seconds=Math.floor(Math.max(0,ms)/1000);
  return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}
export const MAX_TEMPO_SECONDS = 12*60;

// Estimate rhythmic pulse in a stable window. Reject weak/nonperiodic windows.
// Beat vs subdivision cannot always be distinguished from acoustic audio alone.
export function estimatePulse(data: Float32Array, sampleRate: number, start: number, end: number) {
  const hop=Math.round(sampleRate*.01), lo=Math.max(0,Math.round(start*sampleRate));
  const hi=Math.min(data.length,Math.round(end*sampleRate));
  if(hi-lo<sampleRate*10) return null;
  const flux:number[]=[];
  let prev=0, last=0;
  for(let i=lo;i+hop<=hi;i+=hop) {
    let energy=0;
    for(let j=i;j<i+hop;j+=2) {
      const x=data[j];
      const y=.45*x+.55*(x-last);
      last=x; energy+=y*y;
    }
    const level=Math.log1p(300*Math.sqrt(energy/(hop/2)));
    flux.push(Math.max(0,level-prev));
    prev=level;
  }
  const average=flux.reduce((a,b)=>a+b,0)/flux.length;
  if(average<.005) return null;
  const centered=flux.map((v,i)=>i<3?0:v-average);
  const scores=new Map<number,number>();
  for(let lag=32;lag<=110;lag++) {
    let xy=0,xx=0,yy=0;
    for(let i=lag;i<centered.length;i++){
      const x=centered[i],y=centered[i-lag];xy+=x*y;xx+=x*x;yy+=y*y;
    }
    scores.set(lag,xy/Math.sqrt(xx*yy||1));
  }
  const peaks=[...scores].filter(([lag,v])=>v>(scores.get(lag-1)??-1)&&v>=(scores.get(lag+1)??-1)).sort((a,b)=>b[1]-a[1]);
  const best=peaks[0];
  if(!best || best[1]<.22) return null;
  const rival=peaks.find(([lag])=>Math.abs(lag-best[0])>3 && Math.abs(lag-best[0]*2)>4 && Math.abs(lag*2-best[0])>4);
  if(rival && rival[1]>best[1]*.92) return null;
  const value=(lag:number)=>Math.round(60*sampleRate/(hop*lag));
  const related=peaks.find(([lag,v])=>lag!==best[0]&&v>=best[1]*.7&&(Math.abs(lag-best[0]*2)<=3||Math.abs(lag*2-best[0])<=3));
  return {bpm:value(best[0]), alternate:related?value(related[0]):undefined};
}

export type ConfirmedPlay = { title: string; startMs: number; endMs: number };
export function confirmedPlays(input: unknown, durationMs: number): ConfirmedPlay[] {
  if (!Array.isArray(input) || !Number.isFinite(durationMs) || durationMs <= 0) return [];
  return input.filter((v): v is ConfirmedPlay => typeof v?.title === "string" &&
    v.title.trim().length > 0 && v.title.length <= 240 && Number.isInteger(v.startMs) &&
    Number.isInteger(v.endMs) && v.startMs >= 0 && v.startMs < v.endMs &&
    v.endMs <= durationMs).slice(0, 150).sort((a,b)=>a.startMs-b.startMs);
}
export function confirmedSongs(spans: ConfirmedPlay[]) {
  const songs = new Map<string, {title: string; ms: number; spans: ConfirmedPlay[]}>();
  for (const span of spans) {
    const title = span.title.trim();
    const key = title.toLocaleLowerCase();
    const song = songs.get(key) ?? {title, ms: 0, spans: []};
    song.spans.push(span);
    songs.set(key, song);
  }
  for (const song of songs.values()) {
    song.spans.sort((a,b)=>a.startMs-b.startMs);
    let covered = 0;
    for (const span of song.spans) {
      song.ms += Math.max(0,span.endMs-Math.max(covered,span.startMs));
      covered = Math.max(covered,span.endMs);
    }
  }
  return [...songs.values()];
}
