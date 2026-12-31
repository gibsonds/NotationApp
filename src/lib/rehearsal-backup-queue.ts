import type { RehearsalSession } from "./rehearsal-recording";

export type BackupStage="queued"|"audio"|"activity"|"receipt"|"saved"|"error"|"skipped";
export type BackupProgress={stage:BackupStage;message?:string};

export function pendingRehearsalBackups(rows:RehearsalSession[],owner:string) {
  return rows.filter(s=>s.owner===owner&&!s.syncedEventsBytes&&s.state!=="recording"&&!s.reportSynced&&s.bytes>0&&
    (!s.localAudioRemoved||s.cloud==="saved"));
}

/** One user-authorized snapshot; exactly one take is active at a time.
 * Re-read the local row before each attempt to avoid repeating a saved upload.
 * A failed take does not block the rest. Stopping never discards local data. */
export async function runRehearsalBackupQueue(
  owner:string,ids:string[],ops:{
    list:()=>Promise<RehearsalSession[]>;
    backup:(s:RehearsalSession,progress:(stage:"audio"|"activity"|"receipt")=>void)=>Promise<void>;
    canContinue:()=>boolean;
    update:(id:string,progress:BackupProgress)=>void;
    afterTake:()=>Promise<void>;
  },
) {
  const unique=[...new Set(ids)];
  let saved=0,failed=0,skipped=0;
  unique.forEach(id=>ops.update(id,{stage:"queued"}));
  for(const id of unique) {
    if(!ops.canContinue()) {
      ops.update(id,{stage:"skipped",message:"Not attempted — choose Back up again."});skipped++;continue;
    }
    try {
      const rows=await ops.list();
      if(!ops.canContinue()) {
        ops.update(id,{stage:"skipped",message:"Not attempted — choose Back up again."});skipped++;continue;
      }
      const pending=pendingRehearsalBackups(rows,owner).find(s=>s.id===id);
      if(!pending) {
        const existing=rows.find(s=>s.owner===owner&&s.id===id);
        if(existing?.reportSynced){ops.update(id,{stage:"saved"});saved++;}
        else {ops.update(id,{stage:"skipped",message:"Not available for backup."});skipped++;}
        continue;
      }
      ops.update(id,{stage:pending.cloud==="saved"?"receipt":"audio"});
      await ops.backup(pending,stage=>ops.update(id,{stage}));
      ops.update(id,{stage:"saved"});saved++;
    }catch(e) {
      ops.update(id,{stage:"error",message:e instanceof Error?e.message:"Backup failed. Original is retained."});failed++;
    }finally {
      await ops.afterTake();
    }
  }
  return {saved,failed,skipped};
}
