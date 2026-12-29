// Server-selected, account-private S3 object keys. No client-supplied
// destination, bucket name, object key, credentials, or arbitrary MIME.
import { createHash } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { Sha256 } from "@smithy/core/checksum";
import { HttpRequest, buildQueryString } from "@smithy/core/protocols";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { RequestError } from "./security";

const MAX_AUDIO_BYTES=512*1024*1024;
const MAX_LOG_BYTES=8*1024*1024;
const MAX_REVIEW_BYTES=256*1024;
const extensions:Record<string,string>={"audio/mp4":"m4a","audio/webm":"webm","audio/ogg":"ogg","audio/wav":"wav","audio/mpeg":"mp3","audio/aac":"aac","audio/x-m4a":"m4a"};
export interface BackupSpec { kind:"audio"|"events"; bytes:number; mimeType:string; filename:string; verifyOnly:boolean }

export function validateBackup(id:string,b:Record<string,unknown>):BackupSpec {
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))
    throw new RequestError(400,"Invalid rehearsal ID.");
  if(Object.keys(b).some(key=>!["kind","bytes","mimeType","verifyOnly"].includes(key)))
    throw new RequestError(400,"Unexpected backup field.");
  if(b.kind!=="audio"&&b.kind!=="events")throw new RequestError(400,"Invalid backup type.");
  if(typeof b.bytes!=="number"||!Number.isSafeInteger(b.bytes)||b.bytes<=0||b.bytes>(b.kind==="audio"?MAX_AUDIO_BYTES:MAX_LOG_BYTES))
    throw new RequestError(400,"Invalid recording size.");
  if(typeof b.mimeType!=="string")throw new RequestError(400,"Invalid content type.");
  const ext=b.kind==="audio"&&Object.hasOwn(extensions,b.mimeType)?extensions[b.mimeType]:undefined;
  if(b.kind==="audio"&&!ext||b.kind==="events"&&b.mimeType!=="application/json")
    throw new RequestError(400,"Unsupported recording format.");
  if(b.verifyOnly!==undefined&&typeof b.verifyOnly!=="boolean")throw new RequestError(400,"Invalid verification option.");
  return {kind:b.kind,bytes:b.bytes,mimeType:b.mimeType,filename:ext?"recording."+ext:"activity.json",verifyOnly:b.verifyOnly===true};
}
export const recordingOwner=(sub:string)=>createHash("sha256").update(sub).digest("hex");
export function recordingObjectKey(sub:string,id:string,spec:BackupSpec) {
  return "accounts/"+recordingOwner(sub)+"/rehearsals/"+id.toLowerCase()+"/"+spec.filename;
}
export const captureHeader="x-amz-meta-charts-capture";
export function listeningKey(owner:string,id:string) {
  if(!/^[a-f0-9]{64}$/.test(owner))throw new RequestError(400,"Invalid account.");
  validateBackup(id,{kind:"audio",bytes:1,mimeType:"audio/mp4"});
  return "accounts/"+owner+"/listening/v1/"+id.toLowerCase()+"/recording.m4a";
}
export function rehearsalOrigin() {
  const bucket=process.env.REHEARSAL_BUCKET;
  const region=process.env.AWS_REGION??"us-east-1";
  if(!bucket||!/^notation-charts-rehearsals-[a-z0-9-]+$/.test(bucket)||!/^us-[a-z]+-\d+$/.test(region))
    throw new RequestError(503,"Recording backup is not configured.");
  const hostname=bucket+".s3."+region+".amazonaws.com";
  const signer=new SignatureV4({credentials:defaultProvider(),region,service:"s3",sha256:Sha256,uriEscapePath:false});
  return {hostname,signer};
}

export async function readCombinedReview(sub:string,id:string,body:Record<string,unknown>) {
  if(Object.keys(body).length!==1 || body.review!==true)
    throw new RequestError(400,"Unexpected review field.");
  const spec=validateBackup(id,{kind:"events",bytes:1,mimeType:"application/json"});
  const {hostname,signer}=rehearsalOrigin();
  const path="/"+recordingObjectKey(sub,id,spec);
  const get=await signer.sign(new HttpRequest({method:"GET",protocol:"https:",hostname,path,headers:{host:hostname}}));
  const res=await fetch("https://"+hostname+path,{method:"GET",headers:get.headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  const length=Number(res.headers.get("content-length"));
  if(!res.ok || !res.body || !Number.isInteger(length) || length<=0 || length>MAX_REVIEW_BYTES) {
    await res.body?.cancel();
    throw new RequestError(404,"No combined report is available for this account.");
  }
  const reader=res.body.getReader();
  const bytes=new Uint8Array(length);
  let offset=0;
  try {
    for (;;) {
      const chunk=await reader.read(); if(chunk.done)break;
      if(offset+chunk.value.byteLength>length) throw new Error("invalid review size");
      bytes.set(chunk.value,offset);offset+=chunk.value.byteLength;
    }
    if(offset!==length)throw new Error("invalid review length");
  } finally { await reader.cancel(); }
  let manifest:Record<string,unknown>;
  try {manifest=JSON.parse(new TextDecoder().decode(bytes));}
  catch {throw new RequestError(404,"No combined report is available for this account.");}
  if(!manifest || manifest.format!=="charts-combined-review-v1" || manifest.id!==id.toLowerCase())
    throw new RequestError(404,"No combined report is available for this account.");
  const mediaPath="/"+recordingObjectKey(sub,id,{...spec,filename:"recording.m4a"});
  const grant=await signer.presign(new HttpRequest({method:"GET",protocol:"https:",hostname,path:mediaPath,
    query:{"response-cache-control":"private, no-store"},
    headers:{host:hostname,"x-amz-content-sha256":"UNSIGNED-PAYLOAD"}}),{expiresIn:600});
  return {manifest,audioUrl:"https://"+hostname+mediaPath+"?"+buildQueryString(grant.query??{})};
}

async function backupReadUrl(sub:string,id:string,spec:BackupSpec){
  await rehearsalBackup(sub,id,{kind:spec.kind,bytes:spec.bytes,mimeType:spec.mimeType,verifyOnly:true});
  return privateReadUrl(recordingObjectKey(sub,id,spec));
}
async function privateReadUrl(key:string){
  const {hostname,signer}=rehearsalOrigin();
  const path="/"+key;
  const grant=await signer.presign(new HttpRequest({method:"GET",protocol:"https:",hostname,path,
    query:{"response-cache-control":"private, no-store"},
    headers:{host:hostname,"x-amz-content-sha256":"UNSIGNED-PAYLOAD"}}),{expiresIn:600});
  return "https://"+hostname+path+"?"+buildQueryString(grant.query??{});
}
export async function listeningReadUrl(sub:string,id:string) {
  return {audioUrl:await privateReadUrl(listeningKey(recordingOwner(sub),id))};
}
export async function readTakeAudio(sub:string,id:string,body:Record<string,unknown>) {
  const {takeAudio,...fields}=body;
  if(takeAudio!==true||Object.keys(fields).some(key=>key!=="bytes"&&key!=="mimeType"))
    throw new RequestError(400,"Unexpected take audio field.");
  const spec=validateBackup(id,{...fields,kind:"audio",verifyOnly:true});
  return {audioUrl:await backupReadUrl(sub,id,spec)};
}
export async function readTakeEvents(sub:string,id:string,body:Record<string,unknown>) {
  if(body.takeEvents!==true||Object.keys(body).some(key=>key!=="takeEvents"&&key!=="bytes"))
    throw new RequestError(400,"Unexpected take activity field.");
  const spec=validateBackup(id,{kind:"events",mimeType:"application/json",bytes:body.bytes,verifyOnly:true});
  return {eventsUrl:await backupReadUrl(sub,id,spec)};
}

export async function verifiedActivitySize(sub:string,id:string):Promise<number> {
  const spec=validateBackup(id,{kind:"events",mimeType:"application/json",bytes:1});
  const {hostname,signer}=rehearsalOrigin(),path="/"+recordingObjectKey(sub,id,spec);
  const head=await signer.sign(new HttpRequest({method:"HEAD",protocol:"https:",hostname,path,headers:{host:hostname}}));
  const result=await fetch("https://"+hostname+path,{method:"HEAD",headers:head.headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  const n=Number(result.headers.get("content-length"));
  // The untyped receipt route must never adopt a marked registration,
  // including during a pause in processing or a cohort configuration change.
  if(result.headers.has(captureHeader))throw new RequestError(409,"This recorder take needs its original registration.");
  if(!result.ok||!Number.isSafeInteger(n)||n<=0||n>MAX_LOG_BYTES||result.headers.get("content-type")!=="application/json")
    throw new RequestError(409,"The private activity backup has not been verified.");
  return n;
}

async function inspectBackup(sub:string,id:string,spec:BackupSpec){
  const {hostname,signer}=rehearsalOrigin();
  const path="/"+recordingObjectKey(sub,id,spec);
  const head=await signer.sign(new HttpRequest({method:"HEAD",protocol:"https:",hostname,path,headers:{host:hostname}}));
  const found=await fetch("https://"+hostname+path,{method:"HEAD",headers:head.headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  // S3 returns 403 for missing objects when ListBucket is not granted.
  // All writes still require If-None-Match and a subsequent verification.
  if(!found.ok&&found.status!==403&&found.status!==404)throw new RequestError(503,"S3 verification unavailable.");
  return {found,hostname,path,signer};
}

export async function requireUnusedCapture(sub:string,id:string,spec:BackupSpec){
  const {found}=await inspectBackup(sub,id,spec);
  if(found.ok)throw new RequestError(409,"A backup already exists for this take. Original preserved.");
}

export async function rehearsalBackup(sub:string,id:string,body:Record<string,unknown>,capture?:string) {
  const spec=validateBackup(id,body);
  const {found,hostname,path,signer}=await inspectBackup(sub,id,spec);
  if(found.ok) {
    if(found.headers.get("content-length")!==String(spec.bytes)||found.headers.get("content-type")!==spec.mimeType||
      (capture!==undefined&&found.headers.get(captureHeader)!==capture))
      throw new RequestError(409,"A different backup already exists for this rehearsal. Original preserved.");
    return {saved:true};
  }
  if(spec.verifyOnly)throw new RequestError(409,"Backup has not been verified.");
  const headers={"content-type":spec.mimeType,"if-none-match":"*","x-amz-content-sha256":"UNSIGNED-PAYLOAD",
    ...(capture?{[captureHeader]:capture}:{})};
  const signed=await signer.presign(new HttpRequest({
    method:"PUT",protocol:"https:",hostname,path,
    headers:{host:hostname,"content-length":String(spec.bytes),...headers},
  }),{
    expiresIn:1200,unhoistableHeaders:new Set(["x-amz-content-sha256",captureHeader]),
    signableHeaders:new Set(["content-length",...Object.keys(headers)]),
  });
  return {saved:false,url:"https://"+hostname+path+"?"+buildQueryString(signed.query??{}),headers};
}

// Proxy callers are given audio bytes, never a private bucket object URL or key.
// Bounded to stay well below the Lambda synchronous base64 response limit.
export const SHARE_MAX_RANGE=4*1024*1024;
export async function readPrivateAudioRange(sub:string,id:string,bytes:number,mimeType:string,start:number,end:number,listening=false) {
  const spec=validateBackup(id,{kind:"audio",bytes,mimeType,verifyOnly:true});
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=bytes||end-start+1>SHARE_MAX_RANGE)
    throw new RequestError(416,"Invalid audio range.");
  const {hostname,signer}=rehearsalOrigin();
  const path="/"+(listening?listeningKey(recordingOwner(sub),id):recordingObjectKey(sub,id,spec));
  const request=await signer.sign(new HttpRequest({method:"GET",protocol:"https:",hostname,path,headers:{host:hostname,range:`bytes=${start}-${end}`}}));
  const response=await fetch("https://"+hostname+path,{method:"GET",headers:request.headers,redirect:"error",signal:AbortSignal.timeout(15000)});
  const expected=end-start+1;
  if(response.status!==206||response.headers.get("content-type")!==mimeType||
    response.headers.get("content-range")!==`bytes ${start}-${end}/${bytes}`||
    response.headers.get("content-length")!==String(expected)){
      await response.body?.cancel();
      throw new RequestError(404,"This shared take is unavailable.");
  }
  const buffer=Buffer.from(await response.arrayBuffer());
  if(buffer.length!==expected)throw new RequestError(404,"This shared take is unavailable.");
  return buffer;
}
