import {randomUUID} from "node:crypto";
import {GetCommand,QueryCommand,TransactWriteCommand,UpdateCommand} from "@aws-sdk/lib-dynamodb";
import type {DynamoDBStreamEvent,ScheduledEvent} from "aws-lambda";
import {ddb,TABLE} from "./ddb";
import {confirmCapture,jobKey,jobsTable,processingOwners,readJob,reportKey,sourceObject,takeId,type Job} from "./rehearsal-capture";
import {makePrivateCopy} from "./rehearsal-media";

const maxAttempts=3;
const leaseMs=16*60000; // longer than the worker Lambda's hard timeout
const lostRace=(error:unknown)=>(error as Error).name==="ConditionalCheckFailedException";
// Operational outcomes only. Never log event, receipt, media or error data.
function outcome(state:"ready"|"partial"|"failed"|"retry"|"parked"|"recovered"){
  console.info(JSON.stringify({component:"rehearsal-processing",state}));
}

async function claim(job:Job){
  const lease=randomUUID(),now=Date.now();
  try{
    await ddb.send(new UpdateCommand({TableName:jobsTable(),Key:jobKey(job.pk,job.source.id),
      ConditionExpression:"phase IN (:queued,:running) AND due <= :now AND registration = :id AND attempts = :attempts",
      UpdateExpression:"SET phase = :running, #lease = :lease, due = :due, attempts = attempts + :one",
      ExpressionAttributeNames:{"#lease":"lease"},ExpressionAttributeValues:{
        ":queued":"queued",":running":"running",":now":now,":id":job.registration,":attempts":job.attempts,
        ":one":1,":lease":lease,":due":now+leaseMs}}));
    return {...job,lease,attempts:job.attempts+1};
  }catch(error){if(!lostRace(error))throw error;}
}

// One generated result per original receipt. The owner's group view combines
// these independently, so a late take cannot replace a sibling or manual cue.
async function finish(job:Job&{lease:string},result:Record<string,unknown>,phase:"ready"|"failed"){
  await ddb.send(new TransactWriteCommand({TransactItems:[
    {Update:{TableName:jobsTable(),Key:jobKey(job.pk,job.source.id),
      ConditionExpression:"phase = :running AND #lease = :lease",
      UpdateExpression:"SET phase = :done REMOVE #queue, due, #lease",
      ExpressionAttributeNames:{"#queue":"queue","#lease":"lease"},
      ExpressionAttributeValues:{":running":"running",":lease":job.lease,":done":phase}}},
    {Update:{TableName:TABLE,Key:reportKey(job.pk,job.source.id),
      ConditionExpression:"#origin = :origin AND rehearsalId = :group AND processing.#s = :queued",
      UpdateExpression:"SET processing = :result",
      ExpressionAttributeNames:{"#origin":"origin","#s":"status"},ExpressionAttributeValues:{
        ":origin":"capture-v1",":group":job.source.rehearsalId,":queued":"queued",":result":{status:phase,...result}}}},
  ]}));
  outcome(result.partial?"partial":phase);
}

async function processTake(job:Job){
  const claimed=await claim(job);
  if(!claimed)return;
  if(claimed.attempts>maxAttempts){
    // Covers a hard timeout on the last allowed attempt.
    await finish(claimed,{},"failed");
    return;
  }
  try{
    const {Item:receipt}=await ddb.send(new GetCommand({TableName:TABLE,Key:reportKey(job.pk,job.source.id),ConsistentRead:true}));
    if(receipt?.origin!=="capture-v1"||receipt.processing?.status!=="queued"||
      !Object.entries(job.source).every(([k,v])=>receipt[k]===v))throw Error("Unverified receipt.");
    await sourceObject(job,"events","HEAD");
    const {damaged,...copy}=await makePrivateCopy(job);
    const activityMs=receipt.activity.activityMs;
    const partial=damaged||receipt.activity.interrupted||activityMs-copy.waveform.audioDurationMs>2000;
    await finish(claimed,{...copy,partial,activityMs},"ready");
  }catch{
    if(claimed.attempts>=maxAttempts){
      await finish(claimed,{},"failed");
      return;
    }
    // If the result commit succeeded but the response was lost, this fails
    // its lease condition. A stale worker cannot undo another worker's work.
    try{
      await ddb.send(new UpdateCommand({TableName:jobsTable(),Key:jobKey(job.pk,job.source.id),
        ConditionExpression:"phase = :running AND #lease = :lease",
        UpdateExpression:"SET phase = :queued, due = :due REMOVE #lease",
        ExpressionAttributeNames:{"#lease":"lease"},ExpressionAttributeValues:{
          ":running":"running",":lease":claimed.lease,":queued":"queued",":due":Date.now()+60000*2**(claimed.attempts-1)}}));
      outcome("retry");
    }catch(error){if(!lostRace(error))throw error;}
  }
}

async function checkPending(job:Job){
  try{await confirmCapture(job);outcome("recovered");}
  catch{
    // Recheck known, opted-in registrations for a week. A much later device
    // retry can still use the same registration and confirm without a PUT.
    const age=Date.now()-job.created;
    const parked=age>7*86400000;
    try{
      await ddb.send(new UpdateCommand({TableName:jobsTable(),Key:jobKey(job.pk,job.source.id),
        ConditionExpression:"phase = :waiting AND registration = :id AND due = :previous",
        UpdateExpression:parked?"REMOVE #queue, due":"SET due = :next",
        ...(parked?{ExpressionAttributeNames:{"#queue":"queue"}}:{}),
        ExpressionAttributeValues:{":waiting":"waiting",":id":job.registration,":previous":job.due,
          ...(!parked?{":next":Date.now()+Math.min(3600000,Math.max(60000,Math.floor(age/2)))}:{})}}));
      if(parked)outcome("parked");
    }catch(error){if(!lostRace(error))throw error;}
  }
}

async function runKey(owner:string,sk:string,verify:boolean){
  if(typeof sk!=="string"||!sk.startsWith("v1#")||!takeId.test(sk.slice(3)))return;
  // Do not trust event payloads or an eventually consistent index to authorize
  // work. Re-read the exact live owner/take row, including the retry deadline.
  const job=await readJob(owner,sk.slice(3));
  if(!job||job.due===undefined||job.due>Date.now())return;
  if(verify&&job.phase==="waiting")await checkPending(job);
  if(!verify&&(job.phase==="queued"||job.phase==="running"))await processTake(job);
}

async function due(queue:"verify"|"process",limit:number){
  const pages=await Promise.all(processingOwners().map(pk=>ddb.send(new QueryCommand({
    TableName:jobsTable(),IndexName:"due-index",KeyConditionExpression:"#queue = :queue AND due <= :now",
    ExpressionAttributeNames:{"#queue":"queue"},ExpressionAttributeValues:{":queue":queue+"#"+pk,":now":Date.now()},Limit:limit,
  }))));
  return pages.flatMap(p=>p.Items??[]).sort((a,b)=>a.due-b.due).slice(0,limit);
}

export async function handler(event:DynamoDBStreamEvent|ScheduledEvent){
  if("Records" in event){
    // CDK uses a batch of one, filtering for queued transitions. There is
    // intentionally no object-created handler for either bucket prefix.
    for(const record of event.Records){
      const row=record.dynamodb;
      if(record.eventSource!=="aws:dynamodb"||record.eventName!=="MODIFY"||row?.NewImage?.phase?.S!=="queued")continue;
      await runKey(row.Keys?.pk?.S??"",row.Keys?.sk?.S??"",false);
    }
  }else if(event.source==="aws.events"&&event["detail-type"]==="Scheduled Event"){
    // This path alone is sufficient if the stream is unavailable or expired.
    const pending=await due("verify",6);
    await Promise.all(pending.map(item=>runKey(item.pk,item.sk,true)));
    const [next]=await due("process",1);
    if(next)await runKey(next.pk,next.sk,false);
  }
}
