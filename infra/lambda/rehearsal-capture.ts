import {randomUUID} from "node:crypto";
import {GetCommand,TransactWriteCommand,UpdateCommand} from "@aws-sdk/lib-dynamodb";
import {HttpRequest} from "@smithy/core/protocols";
import {ddb,TABLE} from "./ddb";
import {captureHeader,recordingOwner,rehearsalBackup,rehearsalOrigin,requireUnusedCapture,validateBackup} from "./rehearsal-backup";
import {RequestError} from "./security";

export const takeId=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const reportPartition=(owner:string)=>"REHEARSAL_REPORTS#"+owner;
export const reportKey=(owner:string,id:string)=>({pk:reportPartition(owner),sk:id});
export const jobKey=(owner:string,id:string)=>({pk:owner,sk:"v1#"+id});
export function jobsTable(){
  const table=process.env.REHEARSAL_JOBS_TABLE;
  if(!table||table===TABLE)throw new RequestError(503,"Automatic reports unavailable.");
  return table;
}
export function processingOwners(){
  if(!process.env.REHEARSAL_JOBS_TABLE||process.env.REHEARSAL_JOBS_TABLE===TABLE)return [];
  const owners=[...new Set((process.env.REHEARSAL_PROCESSING_OWNERS??"").split(","))];
  return owners.length<=8&&owners.every(v=>/^[a-f0-9]{64}$/.test(v))?owners:[];
}
export const enabledOwner=(owner:string)=>processingOwners().includes(owner);

export function reportDetails(id:string,body:Record<string,unknown>){
  const {startedAt,endedAt,rehearsalId}=body;
  if(typeof startedAt!=="number"||typeof endedAt!=="number"||!Number.isSafeInteger(startedAt)||!Number.isSafeInteger(endedAt)||
    startedAt<=0||endedAt<startedAt||endedAt>Date.now()+24*60*60*1000||
    (rehearsalId!==undefined&&(typeof rehearsalId!=="string"||!takeId.test(rehearsalId))))
    throw new RequestError(400,"Invalid report details.");
  const spec=validateBackup(id,{kind:"audio",bytes:body.bytes,mimeType:body.mimeType});
  return {id:id.toLowerCase(),startedAt,endedAt,bytes:spec.bytes,mimeType:spec.mimeType,
    ...(typeof rehearsalId==="string"?{rehearsalId:rehearsalId.toLowerCase()}:{})};
}
type Details=ReturnType<typeof reportDetails>;
export type Capture=Details&{rehearsalId:string;eventsBytes:number};
export type Job={
  pk:string;sk:string;source:Capture;registration:string;created:number;attempts:number;
  phase:"waiting"|"queued"|"running"|"failed"|"ready";due?:number;lease?:string;
};
export const conflict=()=>new RequestError(409,"This take is already indexed with different report details.");
function matches(a:Details,b:Details){
  return a.id===b.id&&a.rehearsalId===b.rehearsalId&&a.startedAt===b.startedAt&&a.endedAt===b.endedAt&&
    a.mimeType===b.mimeType&&a.bytes===b.bytes;
}
export async function readJob(owner:string,id:string):Promise<Job|undefined>{
  if(!takeId.test(id)||!enabledOwner(owner))return;
  const {Item}=await ddb.send(new GetCommand({TableName:jobsTable(),Key:jobKey(owner,id),ConsistentRead:true}));
  if(!Item)return;
  const job=Item as Job;
  if(job.pk!==owner||job.sk!==jobKey(owner,id).sk||job.source?.id!==id||!takeId.test(job.registration)||
    !["waiting","queued","running","failed","ready"].includes(job.phase)||
    !Number.isSafeInteger(job.attempts)||job.attempts<0||!Number.isSafeInteger(job.created)||
    job.due!==undefined&&!Number.isSafeInteger(job.due)||
    !takeId.test(job.source.rehearsalId)||job.source.rehearsalId===id)throw conflict();
  return job;
}

// Only an authenticated, enabled owner can opt in before uploading a new
// capture. Neither a legacy receipt nor a manual M4A can be promoted later.
export async function prepareCapture(sub:string,id:string,body:Record<string,unknown>){
  const owner=recordingOwner(sub);
  if(!enabledOwner(owner))throw new RequestError(403,"Automatic reports unavailable for this account.");
  if(body.prepareCapture!==true||Object.keys(body).some(k=>!["prepareCapture","bytes","eventsBytes","mimeType","startedAt","endedAt","rehearsalId"].includes(k)))
    throw new RequestError(400,"Unexpected capture field.");
  const details=reportDetails(id,body);
  if(!details.rehearsalId||details.rehearsalId===details.id||!["audio/mp4","audio/webm","audio/ogg"].includes(details.mimeType))
    throw new RequestError(400,"Expected an original recorder take.");
  const events=validateBackup(id,{kind:"events",bytes:body.eventsBytes,mimeType:"application/json"});
  const source:Capture={...details,rehearsalId:details.rehearsalId,eventsBytes:events.bytes};
  const checkExisting=async(existing?:Job)=>{
    if(!existing||!matches(existing.source,source)||existing.source.eventsBytes!==source.eventsBytes)throw conflict();
    if(existing.phase==="waiting"&&existing.due===undefined){
      // A returning device gives a parked upload another bounded recovery
      // window. Preserve the registration and both immutable object keys.
      const now=Date.now();
      try{
        await ddb.send(new UpdateCommand({TableName:jobsTable(),Key:jobKey(owner,source.id),
          ConditionExpression:"phase = :waiting AND registration = :id AND attribute_not_exists(due)",
          UpdateExpression:"SET #queue = :queue, due = :due, created = :now",
          ExpressionAttributeNames:{"#queue":"queue"},ExpressionAttributeValues:{
            ":waiting":"waiting",":id":existing.registration,":queue":"verify#"+owner,":due":now+60000,":now":now}}));
      }catch(error){if((error as Error).name!=="ConditionalCheckFailedException")throw error;}
    }
    return {prepared:true};
  };
  const previous=await readJob(owner,source.id);
  if(previous)return checkExisting(previous);
  const created=Date.now();
  const job:Job={...jobKey(owner,source.id),phase:"waiting",source,created,registration:randomUUID(),attempts:0,due:created+60000};
  try{
    // A pre-existing manual backup may be missing only its receipt. Leave
    // that take available for Sync report, even if it has the same sizes.
    await Promise.all([
      requireUnusedCapture(sub,id,validateBackup(id,{kind:"audio",bytes:source.bytes,mimeType:source.mimeType})),
      requireUnusedCapture(sub,id,events),
    ]);
    await ddb.send(new TransactWriteCommand({TransactItems:[
      {ConditionCheck:{TableName:TABLE,Key:reportKey(owner,source.id),ConditionExpression:"attribute_not_exists(pk)"}},
      {Put:{TableName:jobsTable(),Item:{...job,queue:"verify#"+owner},ConditionExpression:"attribute_not_exists(pk)"}},
    ]}));
  }catch(error){
    if((error as Error).name!=="TransactionCanceledException"&&!(error instanceof RequestError&&error.statusCode===409))throw error;
    return checkExisting(await readJob(owner,source.id));
  }
  return {prepared:true};
}

export async function captureGrant(sub:string,id:string,body:Record<string,unknown>){
  const {capture,...fields}=body;
  const spec=validateBackup(id,fields);
  const job=await readJob(recordingOwner(sub),id.toLowerCase());
  if(capture!==true||!job)throw new RequestError(409,"Register this capture before uploading.");
  const source=job.source;
  if(spec.kind==="audio"?spec.bytes!==source.bytes||spec.mimeType!==source.mimeType:spec.bytes!==source.eventsBytes)
    throw conflict();
  return rehearsalBackup(sub,id,{...fields,verifyOnly:spec.verifyOnly||job.phase!=="waiting"},job.registration);
}

export async function manualGrant(sub:string,id:string,body:Record<string,unknown>){
  // A manual request must never mint an unmarked PUT over a pending capture.
  const job=await readJob(recordingOwner(sub),id.toLowerCase());
  if(job)return rehearsalBackup(sub,id,{...body,verifyOnly:true},job.registration);
  return rehearsalBackup(sub,id,body);
}

// The worker only needs opaque account hashes. Never persist a bearer, a
// presigned URL, raw events, audio or an account subject in the work queue.
export async function sourceObject(job:Job,kind:"audio"|"events",method:"HEAD"|"GET"){
  const {source,pk}=job;
  const spec=validateBackup(source.id,kind==="audio"?{kind,bytes:source.bytes,mimeType:source.mimeType}:
    {kind,bytes:source.eventsBytes,mimeType:"application/json"});
  const {hostname,signer}=rehearsalOrigin();
  const path="/accounts/"+pk+"/rehearsals/"+source.id+"/"+spec.filename;
  const req=await signer.sign(new HttpRequest({method,protocol:"https:",hostname,path,headers:{host:hostname}}));
  const res=await fetch("https://"+hostname+path,{method,headers:req.headers,redirect:"error",
    signal:AbortSignal.timeout(kind==="audio"&&method==="GET"?120000:10000)});
  if(res.status!==200||res.headers.get("content-length")!==String(spec.bytes)||res.headers.get("content-type")!==spec.mimeType||
    res.headers.get(captureHeader)!==job.registration||res.headers.get("content-encoding")||method==="GET"&&!res.body){
    await res.body?.cancel();
    throw new RequestError(409,"The original capture could not be verified.");
  }
  return res;
}

export type Activity={activityMs:number;interrupted:boolean};
function invalidActivity():never{throw new RequestError(409,"The private activity did not match this capture.");}
export function validateActivity(value:unknown,source:Capture):Activity {
  const archive=value as Record<string,unknown>|null;
  const session=archive?.session as Record<string,unknown>|undefined;
  if(archive?.format!=="charts-rehearsal-v1"||!session||session.id!==source.id||session.rehearsalId!==source.rehearsalId||
    session.bytes!==source.bytes||session.mimeType!==source.mimeType||session.startedAt!==source.startedAt||session.endedAt!==source.endedAt||
    session.automaticReport!==true||session.autoBackup!==true||session.localAudioRemoved||
    typeof session.chunks!=="number"||!Number.isSafeInteger(session.chunks)||session.chunks<1||
    (session.state!=="complete"&&session.state!=="interrupted")||!Array.isArray(archive.events)||archive.events.length>40000||
    (!archive.events.length&&session.state==="complete"&&!session.error))
    invalidActivity();
  let seq=-1,activityMs=0,stopped=false;
  for(const row of archive.events){
    if(!row||row.sessionId!==source.id||!Number.isSafeInteger(row.seq)||row.seq<=seq||
       !Number.isSafeInteger(row.elapsedMs)||row.elapsedMs<activityMs||row.elapsedMs>86400000||
       !Number.isSafeInteger(row.wallTime)||row.wallTime<=0||
       ["chartId","bookId","title","sectionId","sectionLabel"].some(key=>
         row[key]!==undefined&&(typeof row[key]!=="string"||row[key].length>240))||
       row.position!==undefined&&!Number.isFinite(row.position)||row.hidden!==undefined&&typeof row.hidden!=="boolean"||
       !["chart","scroll","marker","stop","outside-chart","back-in-charts","visibility"].includes(row.kind))invalidActivity();
    activityMs=row.elapsedMs;seq=row.seq;
    if(row.kind==="stop")stopped=true;
  }
  // Wall time includes pauses. Never use it to extend media or align cues.
  return {activityMs,interrupted:session.state==="interrupted"||!!session.error||!stopped};
}
export async function readActivity(job:Job){
  const res=await sourceObject(job,"events","GET");
  const reader=res.body!.getReader();
  const data=Buffer.alloc(job.source.eventsBytes);
  let offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(offset+value.byteLength>data.length)invalidActivity();
      data.set(value,offset);offset+=value.byteLength;
    }
  }finally{await reader.cancel();}
  if(offset!==data.length)invalidActivity();
  let archive:unknown;
  try{archive=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));}catch{invalidActivity();}
  return validateActivity(archive,job.source);
}

export async function confirmCapture(job:Job,details:Details=job.source){
  const {pk,source,registration}=job;
  if(!matches(source,details)||!enabledOwner(pk))throw conflict();
  if(job.phase!=="waiting")return {ready:true};
  await Promise.all([sourceObject(job,"audio","HEAD"),sourceObject(job,"events","HEAD")]);
  const activity=await readActivity(job);
  // Receipt and outbox transition are a single commit. A timeout or two
  // concurrent confirmations must never reset a lease or replace a draft.
  try{
    await ddb.send(new TransactWriteCommand({TransactItems:[
      {Put:{TableName:TABLE,Item:{...reportKey(pk,source.id),...source,origin:"capture-v1",activity,processing:{status:"queued"}},
        ConditionExpression:"attribute_not_exists(pk)"}},
      {Update:{TableName:jobsTable(),Key:jobKey(pk,source.id),ConditionExpression:"phase = :waiting AND registration = :id",
        UpdateExpression:"SET phase = :queued, #queue = :work, due = :now",
        ExpressionAttributeNames:{"#queue":"queue"},ExpressionAttributeValues:{
          ":waiting":"waiting",":id":registration,":work":"process#"+pk,":queued":"queued",":now":Date.now()}}},
    ]}));
  }catch(error){
    if((error as Error).name!=="TransactionCanceledException")throw error;
    const current=await readJob(pk,source.id);
    if(!current||current.registration!==registration||current.phase==="waiting")throw conflict();
  }
  return {ready:true};
}

// Only the owner can restart a terminal failure. Replaying this request
// cannot clear the lease of a running worker or requeue a finished draft.
export async function retryCapture(sub:string,id:string,body:Record<string,unknown>){
  if(body.retryProcessing!==true||Object.keys(body).length!==1)throw new RequestError(400,"Unexpected retry field.");
  const owner=recordingOwner(sub),job=await readJob(owner,id.toLowerCase());
  if(!job||job.phase==="waiting")throw new RequestError(404,"No automatic report found.");
  if(job.phase==="failed"){
    try{
      await ddb.send(new TransactWriteCommand({TransactItems:[
        {Update:{TableName:jobsTable(),Key:jobKey(owner,job.source.id),ConditionExpression:"phase = :failed AND registration = :id",
          UpdateExpression:"SET phase = :queued, #queue = :work, due = :now, attempts = :zero",
          ExpressionAttributeNames:{"#queue":"queue"},ExpressionAttributeValues:{":failed":"failed",":queued":"queued",
            ":id":job.registration,":work":"process#"+owner,":now":Date.now(),":zero":0}}},
        {Update:{TableName:TABLE,Key:reportKey(owner,job.source.id),ConditionExpression:"#origin = :origin AND processing.#s = :failed",
          UpdateExpression:"SET processing = :pending",ExpressionAttributeNames:{"#origin":"origin","#s":"status"},
          ExpressionAttributeValues:{":origin":"capture-v1",":failed":"failed",":pending":{status:"queued"}}}},
      ]}));
    }catch(error){
      if((error as Error).name!=="TransactionCanceledException")throw error;
      const current=await readJob(owner,job.source.id);
      if(current?.registration!==job.registration||!["queued","running","ready"].includes(current.phase))throw conflict();
    }
  }
  return {accepted:true};
}
