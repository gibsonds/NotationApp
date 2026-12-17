import {z} from "zod";
import type {RehearsalEvent} from "./rehearsal-recording";

export const combinedReviewId=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
export const pendingCombinedReview="notation-app-pending-combined-review";
const ms=z.number().int().min(0).max(86_400_000);
const id=z.string().min(1).max(200);
const event=z.object({kind:z.enum(["chart","scroll","visibility","marker","stop","outside-chart","back-in-charts"]),sessionId:combinedReviewId,
  seq:z.number().int().positive(),elapsedMs:ms,wallTime:z.number().int().positive(),chartId:id.optional(),
  title:z.string().max(240).optional(),bookId:id.optional(),sectionId:id.optional(),sectionLabel:z.string().max(240).optional(),
  position:z.number().optional(),hidden:z.boolean().optional()});
const finding=z.object({atMs:ms,category:z.enum(["Change","Work on","App feedback","Excerpt","Spoken comment"]),text:z.string().min(1).max(500),
  fromMs:ms.optional(),toMs:ms.optional()});
const tempo=z.object({title:z.string().min(1).max(240),value:z.string().min(1).max(40),fromMs:ms,toMs:ms});
export const combinedReviewSchema=z.object({format:z.literal("charts-combined-review-v1"),id:combinedReviewId,title:z.string().min(1).max(120),
  startedAt:z.number().int().positive(),endedAt:z.number().int().positive(),durationMs:ms,joinMs:ms,bytes:z.number().int().positive().max(512*1024*1024),
  played:z.array(z.object({title:z.string().min(1).max(240),startMs:ms,endMs:ms})).max(150).optional(),
  events:z.array(event).max(4000),findings:z.array(finding).max(100),tempos:z.array(tempo).max(100)}).refine(m=>
    m.joinMs>0 && m.joinMs<m.durationMs && m.endedAt>=m.startedAt &&
    m.events.every((e,i)=>e.sessionId===m.id && e.elapsedMs<=m.durationMs && (!i || e.seq>m.events[i-1].seq)) &&
    (m.played??[]).every(p=>p.startMs<p.endMs && p.endMs<=m.durationMs) &&
    m.findings.every(n=>n.atMs<=m.durationMs && (n.fromMs===undefined&&n.toMs===undefined ||
        n.fromMs!==undefined&&n.toMs!==undefined&&n.fromMs<n.toMs&&n.toMs<=m.durationMs)) &&
    m.tempos.every(t=>t.fromMs<t.toMs&&t.toMs<=m.durationMs));
export type CombinedReview=z.infer<typeof combinedReviewSchema> & {events:RehearsalEvent[]};
export function privateReviewAudioUrl(value:string,id:string) {
  const u=new URL(value);
  if(u.protocol!=="https:"||u.username||u.password||u.port||
     !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)||
     !new RegExp("^/accounts/[a-f0-9]{64}/rehearsals/"+combinedReviewId.parse(id).toLowerCase()+"/recording\\.m4a$").test(u.pathname))
    throw new Error("Unexpected private audio location.");
  return u;
}
