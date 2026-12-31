import {createHash,randomBytes} from "node:crypto";
import {DeleteCommand,GetCommand,TransactWriteCommand} from "@aws-sdk/lib-dynamodb";
import {ddb,TABLE} from "./ddb";
import {readOwnedRehearsalReceipt} from "./rehearsal-receipts";
import {readPrivateAudioRange,SHARE_MAX_RANGE,validateBackup} from "./rehearsal-backup";
import {RequestError,limitOperation} from "./security";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
// Keep original and listening-copy revocation independent, including for
// existing grants written before there was a processing pipeline.
const active=(sub:string,group:string,listening=false)=>({pk:"REHEARSAL_SHARE_OWNER#"+hash(sub),sk:(listening?"listening-v1#":"")+group});
const grantKey=(digest:string)=>({pk:"REHEARSAL_SHARE_TOKEN#"+digest,sk:"SHARE"});
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const ttlDays=new Set([1,3,7]);
const MAX_TAKES=8;
// Receipts contain wall-clock times, not the decoded media duration.
const MAX_CUE_MS=86_400_000;
type Waveform={bucketMs:number;peaks:number[];audioDurationMs:number};
type CueKind="chart"|"spoken"|"pick";
type Take={id:string;bytes:number;mimeType:string;waveform?:Waveform;partial?:true};
type Cue={take:number;ms:number;label:string;kind?:CueKind};
const kinds=new Set(["chart","spoken","pick"]);
function publicWaveform(raw:unknown):Waveform|undefined{
  if(!raw||typeof raw!=="object")return;
  const {bucketMs,peaks,audioDurationMs}=raw as Record<string,unknown>;
  if(typeof bucketMs!=="number"||!Number.isSafeInteger(bucketMs)||bucketMs<1||bucketMs>MAX_CUE_MS||
     typeof audioDurationMs!=="number"||!Number.isSafeInteger(audioDurationMs)||audioDurationMs<1||audioDurationMs>MAX_CUE_MS||
     !Array.isArray(peaks)||!peaks.length||peaks.length>512||!peaks.every(n=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=-1&&n<=255))return;
  return {bucketMs,peaks,audioDurationMs};
}
type Grant={sub:string;group:string;ttl:number;title:string;takes:Take[];cues:Cue[];listening?:true};
const unavailable=()=>new RequestError(404,"This link expired, was revoked, or is unavailable.");
function getGroup(value:unknown){
  if(typeof value!=="string"||!uuid.test(value))throw new RequestError(400,"Invalid rehearsal.");
  return value.toLowerCase();
}
function label(value:unknown,max:number){
  if(typeof value!=="string"||!value.trim()||value.trim().length>max || /[\u0000-\u001f\u007f]/.test(value))
    throw new RequestError(400,"Invalid shared label.");
  return value.trim();
}
export async function manageRehearsalShare(sub:string,body:Record<string,unknown>){
  const group=getGroup(body.group);
  if(body.listening!==undefined&&body.listening!==true)throw new RequestError(400,"Invalid share request.");
  const listening=body.listening===true;
  const key=active(sub,group,listening),mode=body.share;
  if(mode==="status"||mode==="revoke"){
    if(Object.keys(body).some(k=>!["share","group","listening"].includes(k)))throw new RequestError(400,"Invalid share request.");
    if(mode==="revoke"){
      await ddb.send(new DeleteCommand({TableName:TABLE,Key:key}));
      return {active:false};
    }
    const {Item}=await ddb.send(new GetCommand({TableName:TABLE,Key:key,ConsistentRead:true}));
    return Item&&Item.ttl*1000>Date.now()?{active:true,expiresAt:Item.ttl*1000}:{active:false};
  }
  if(mode!=="create"||Object.keys(body).some(k=>!["share","group","title","days","takeIds","cues","waveforms","confirmed","listening"].includes(k))||
    (listening&&body.waveforms!==undefined)||
    body.confirmed!==true||typeof body.days!=="number"||!ttlDays.has(body.days)||
    !Array.isArray(body.takeIds)||body.takeIds.length<1||body.takeIds.length>MAX_TAKES||
    !Array.isArray(body.cues)||body.cues.length>40)throw new RequestError(400,"Choose takes and confirm who can listen.");
  const title=label(body.title,100);
  const ids=body.takeIds.map(getGroup);
  if(new Set(ids).size!==ids.length)throw new RequestError(400,"Duplicate take.");
  const receipts=await Promise.all(ids.map(id=>readOwnedRehearsalReceipt(sub,id)));
  const takes:Take[]=receipts.map((take,i)=>{
    if((take.rehearsalId??take.id)!==group||take.id!==ids[i])throw new RequestError(404,"That take is not part of this rehearsal.");
    const copy=take.origin==="capture-v1"&&take.processing?.status==="ready"?take.processing:undefined;
    const partial=copy?.partial||take.activity?.interrupted?{partial:true as const}:{};
    if(listening){
      const waveform=publicWaveform(copy?.waveform);
      if(!copy||!waveform)throw new RequestError(409,"A private listening copy is not ready.");
      const spec=validateBackup(ids[i],{kind:"audio",bytes:copy.bytes,mimeType:"audio/mp4"});
      return {id:ids[i],bytes:spec.bytes,mimeType:spec.mimeType,waveform,...partial};
    }
    const spec=validateBackup(ids[i],{kind:"audio",bytes:take.bytes,mimeType:take.mimeType});
    return {id:ids[i],bytes:spec.bytes,mimeType:spec.mimeType,...partial};
  });
  if(body.waveforms!==undefined&&(!Array.isArray(body.waveforms)||body.waveforms.length>takes.length))
    throw new RequestError(400,"Invalid share waveform list.");
  const waves=new Map<number,Waveform>();
  for(const w of (body.waveforms??[]) as Array<Record<string,unknown>>){
    if(!w||typeof w!=="object"||Array.isArray(w)||Object.keys(w).some(k=>!["take","bucketMs","peaks","audioDurationMs"].includes(k))||
       typeof w.take!=="number"||!Number.isSafeInteger(w.take)||w.take<0||w.take>=takes.length||waves.has(w.take))
      throw new RequestError(400,"Invalid share waveform.");
    const waveform=publicWaveform(w);
    if(!waveform)throw new RequestError(400,"Invalid share waveform.");
    waves.set(w.take,waveform);
  }
  const cues:Cue[]=body.cues.map(c=>{
    if(!c||typeof c!=="object"||Array.isArray(c)||Object.keys(c).some(k=>!["take","ms","label","kind"].includes(k))||
       !Number.isSafeInteger(c.take)||!Number.isSafeInteger(c.ms)||c.take<0||c.take>=takes.length||c.ms<0||c.ms>MAX_CUE_MS||(c.kind!==undefined&&!kinds.has(c.kind)))
        throw new RequestError(400,"Choose a valid timestamp and take.");
    const measured=receipts[c.take].processing?.waveform?.audioDurationMs;
    if(typeof measured==="number"&&c.ms>=measured)throw new RequestError(400,"Timestamp is outside the recorded audio.");
    return {take:c.take,ms:c.ms,label:label(c.label,160),...(c.kind?{kind:c.kind}:{})};
  });
  const token=randomBytes(32).toString("base64url"),digest=hash(token);
  const ttl=Math.floor(Date.now()/1000)+body.days*86400;
  const report:Grant={sub,group,ttl,title,takes:takes.map((t,i)=>({...t,...(waves.has(i)?{waveform:waves.get(i)}:{})})),cues,
    ...(listening?{listening:true}:{})};
  await ddb.send(new TransactWriteCommand({TransactItems:[
    {Put:{TableName:TABLE,Item:{...grantKey(digest),...report},ConditionExpression:"attribute_not_exists(pk)"}},
    {Put:{TableName:TABLE,Item:{...key,digest,ttl}}},
  ]}));
  return {active:true,token,expiresAt:ttl*1000};
}

async function activeGrant(token:unknown){
  if(typeof token!=="string"||!tokenPattern.test(token))throw unavailable();
  const digest=hash(token);
  const result=await ddb.send(new GetCommand({TableName:TABLE,Key:grantKey(digest),ConsistentRead:true}));
  const row=result.Item as Grant|undefined;
  if(!row||row.ttl*1000<=Date.now())throw unavailable();
  const owner=await ddb.send(new GetCommand({TableName:TABLE,Key:active(row.sub,row.group,row.listening),ConsistentRead:true}));
  if(owner.Item?.digest!==digest)throw unavailable();
  return {row,digest};
}

export async function redeemRehearsalShare(body:Record<string,unknown>,sourceIp:string){
  const mode=body.share;
  if(mode!=="open"&&mode!=="audio")throw unavailable();
  if(Object.keys(body).some(k=>!(mode==="open"?["share","token"]:["share","token","take","start","end"]).includes(k)))throw unavailable();
  await limitOperation("SHARE_IP:"+hash(sourceIp),"rehearsal-share",360,3600);
  const {row,digest}=await activeGrant(body.token);
  if(mode==="open"){
    await limitOperation("SHARE_LINK:"+digest,"report",75,3600);
    return {report:{title:row.title,expiresAt:row.ttl*1000,
      cues:row.cues.map(({take,ms,label,kind})=>({take,ms,label,...(kind&&kinds.has(kind)?{kind}:{})})),
      takes:row.takes.map(({bytes,mimeType,waveform,partial})=>{
        const aggregate=publicWaveform(waveform);
        return {bytes,mimeType,...(aggregate?{waveform:aggregate}:{}),...(partial===true?{partial:true}:{})};
      })}};
  }
  const {take,start,end}=body;
  if(typeof take!=="number"||!Number.isSafeInteger(take)||take<0||take>=row.takes.length||
    typeof start!=="number"||typeof end!=="number"||!Number.isSafeInteger(start)||!Number.isSafeInteger(end))
      throw new RequestError(416,"Invalid audio range.");
  const t=row.takes[take];
  if(start<0||end<start||end>=t.bytes||end-start+1>SHARE_MAX_RANGE)throw new RequestError(416,"Invalid audio range.");
  // Each invocation is at most 4 MiB. Bound hourly and daily audio
  // requests across every IP using this link, before reading from S3.
  await limitOperation("SHARE_LINK:"+digest,"audio",450,3600);
  await limitOperation("SHARE_LINK:"+digest,"audio-day",1000,86400);
  const audio=row.listening===true
    ?await readPrivateAudioRange(row.sub,t.id,t.bytes,t.mimeType,start,end,true)
    :await readPrivateAudioRange(row.sub,t.id,t.bytes,t.mimeType,start,end);
  return {audio,mimeType:t.mimeType,range:`bytes ${start}-${end}/${t.bytes}`};
}
