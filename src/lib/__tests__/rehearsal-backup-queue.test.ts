import {expect,it,vi} from "vitest";
import {pendingRehearsalBackups,runRehearsalBackupQueue,type BackupProgress} from "../rehearsal-backup-queue";
import type {RehearsalSession} from "../rehearsal-recording";
const take=(id:string,props:Partial<RehearsalSession>={}):RehearsalSession=>({id,owner:"account:a",state:"complete",startedAt:1,bytes:12,chunks:1,bitrate:160000,mimeType:"audio/mp4",autoBackup:false,...props});
it("plans only completed or interrupted unsynced records for the current account",()=>{
  const rows=[take("a"),take("b",{state:"interrupted"}),take("legacy",{cloud:"saved",localAudioRemoved:true}),take("active",{state:"recording"}),take("remote",{syncedEventsBytes:100,reportSynced:true}),take("done",{reportSynced:true}),take("other",{owner:"account:b"}),take("empty",{bytes:0})];
  expect(pendingRehearsalBackups(rows,"account:a").map(s=>s.id)).toEqual(["a","b","legacy"]);
});
it("backs up serially, continues after failures, uses freshly read receipt-only row, and deduplicates selection",async()=>{
  const rows=[take("a"),take("b",{cloud:"saved"}),take("c")];
  let active=0,max=0;const attempts:string[]=[];const statuses:Record<string,BackupProgress>={};
  const result=await runRehearsalBackupQueue("account:a",["a","b","a","c"],{
    list:async()=>rows,
    backup:async(s,progress)=>{
      active++;max=Math.max(max,active);attempts.push(s.id);
      try{progress(s.cloud==="saved"?"receipt":"audio");await Promise.resolve();if(s.id==="a")throw Error("network interrupted");}
      finally{active--;}
    },
    canContinue:()=>true,update:(id,progress)=>statuses[id]=progress,afterTake:async()=>{},
  });
  expect(attempts).toEqual(["a","b","c"]);expect(max).toBe(1);
  expect(result).toEqual({saved:2,failed:1,skipped:0});
  expect(statuses.a).toEqual({stage:"error",message:"network interrupted"});
  expect(statuses.b.stage).toBe("saved");
});
it("stops after current take when capture starts, account changes or user stops queue",async()=>{
  let allowed=true;const backup=vi.fn(async()=>{allowed=false;});const statuses:Record<string,BackupProgress>={};
  const result=await runRehearsalBackupQueue("account:a",["a","b"],{list:async()=>[take("a"),take("b")],backup,canContinue:()=>allowed,update:(id,p)=>statuses[id]=p,afterTake:async()=>{}});
  expect(backup).toHaveBeenCalledTimes(1);expect(result).toEqual({saved:1,failed:0,skipped:1});expect(statuses.b.stage).toBe("skipped");
});

it("rechecks rows after each take and does not re-upload a newly registered report",async()=>{
  let rows=[take("a"),take("b")],calls=0;
  const backup=vi.fn(async()=>{calls++;rows=[take("a",{reportSynced:true}),take("b",{reportSynced:true})];});
  const result=await runRehearsalBackupQueue("account:a",["a","b"],{
    list:async()=>rows,backup,canContinue:()=>true,update:()=>{},afterTake:async()=>{},
  });
  expect(calls).toBe(1);expect(result).toEqual({saved:2,failed:0,skipped:0});
});
