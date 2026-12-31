import {rehearsalTimeline,reviewTime} from "./rehearsal-review";
import {parseSharedCues} from "./shared-rehearsal-report";
import type {RehearsalSession,RehearsalEvent} from "./rehearsal-recording";

// Both keys participate in the existing Clear device cleanup.
export const draftKey=(s:RehearsalSession)=>"notationapp-rehearsal-draft:v1:"+s.owner+":"+s.id;
export const automaticKey=(owner:string)=>"notationapp-rehearsal-automatic:v1:"+owner;
const safeLabel=(s:string)=>s.replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,148);

// Suggestions are based on observed navigation and explicit marks. A set
// plan, private note or wall clock is never evidence of a song or speech.
export function listeningSuggestions(take:RehearsalSession,events:RehearsalEvent[]){
  const copy=take.processing;
  if(copy?.status!=="ready")return "";
  const duration=copy.waveform.audioDurationMs;
  const timeline=rehearsalTimeline(events.filter(e=>e.sessionId===take.id&&e.elapsedMs<duration),duration);
  const charts=timeline.spans.filter(s=>!s.setlist).map(s=>({at:s.startMs,text:"Chart: "+safeLabel(s.title)}));
  const picks=timeline.markers.map(e=>({at:e.elapsedMs,text:"Pick: "+safeLabel(e.sectionLabel||"Marked spot")}));
  return [...charts,...picks].sort((a,b)=>a.at-b.at).slice(0,40)
    .map(row=>reviewTime(row.at)+" | "+row.text).join("\n");
}

export function draftCues(takes:RehearsalSession[],text:Record<string,string>){
  // Store text against stable take IDs. Derive ordinals only for this preview.
  const cues=takes.flatMap((take,i)=>{
    const copy=take.processing;
    if(copy?.status!=="ready"||!Object.hasOwn(text,take.id))throw new Error("Wait for all listening copies to load.");
    const lines=text[take.id].split("\n").filter(s=>s.trim()).map(s=>(i+1)+" | "+s).join("\n");
    return parseSharedCues(lines,takes.length,copy.waveform.audioDurationMs);
  });
  if(cues.length>40)throw new Error("Keep up to 40 timestamps across these takes.");
  return cues;
}
