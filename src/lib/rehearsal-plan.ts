import {z} from "zod";
import {readPerformSetlist} from "./perform-setlist";
import type {SongBankEntry} from "./song-bank";
import type {SongSet} from "./song-sets";

export const OpenRehearsalManagerEvent="charts-open-rehearsal-manager";
export const OpenStandaloneRehearsalEvent="charts-open-standalone-rehearsal";
export const plannedRehearsalSchema=z.object({
  title:z.string().trim().min(1).max(240),
  songs:z.array(z.string().trim().min(1).max(240)).min(1).max(200),
});
export type PlannedRehearsal=z.infer<typeof plannedRehearsalSchema>;
export function rehearsalPlans(songs:SongBankEntry[],sets:SongSet[]){
  const readable=new Map(songs.map(song=>[song.id,song.title]));
  const candidates=[
    ...songs.flatMap(entry=>{
      const groups=readPerformSetlist(entry.score,[]);
      return groups?[{key:"chart:"+entry.id,title:entry.title,songs:groups.flatMap(group=>group.rows.map(row=>row.title))}]:[];
    }),
    ...sets.map(set=>({key:"device:"+set.id,title:set.name,songs:set.songIds.flatMap(id=>readable.get(id)??[])})),
  ];
  return candidates.flatMap(({key,...value})=>{
    const parsed=plannedRehearsalSchema.safeParse(value);
    return parsed.success?[{key,plan:parsed.data}]:[];
  });
}
