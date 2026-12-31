// Optional native codec checks. All storage calls stay in memory. Long
// fixtures are generated on demand and never included in a release.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtemp,open,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Job} from "../lambda/rehearsal-capture";

const ffmpeg=process.env.REHEARSAL_FFMPEG!;
assert(ffmpeg?.startsWith("/"),"Set REHEARSAL_FFMPEG to an absolute binary with fd support.");
Object.assign(process.env,{TABLE_NAME:"Local",AWS_REGION:"us-east-1",AWS_ACCESS_KEY_ID:"local",
  AWS_SECRET_ACCESS_KEY:"local",AWS_SESSION_TOKEN:"",AWS_EC2_METADATA_DISABLED:"true",
  REHEARSAL_BUCKET:"notation-charts-rehearsals-fixture"});

const tone="0.25*sin(2*PI*320*t)";
const cases=[
  {format:"webm",input:"0|"+tone,seconds:3,balance:"centered"},
  {format:"ogg",input:tone,seconds:3,balance:"stereo"},
  {format:"mp4",input:tone+"|-0.4*"+tone,seconds:3,balance:"centered"},
  {format:"mp4",input:tone+"|0.22*sin(2*PI*580*t)",seconds:3,balance:"stereo"},
  ...(process.env.REHEARSAL_LONG_TESTS==="1"?[
    {format:"mp4",input:tone+"|0",seconds:969,balance:"centered"},
    {format:"mp4",input:"0|"+tone,seconds:7205,balance:"centered"},
  ]:[]),
];

for(const {format,input,seconds,balance} of cases){
  test(format+" "+input+" for "+seconds+"s",async t=>{
    const {makePrivateCopy}=await import("../lambda/rehearsal-media");
    const source=execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","aevalsrc="+input+":d="+seconds+":s=48000",
      ...(format==="mp4"?["-c:a","aac","-movflags","empty_moov+frag_keyframe+default_base_moof","-frag_duration","5000000"]:
        ["-c:a","libopus"]),"-f",format,"pipe:1"],{maxBuffer:256*1024*1024,timeout:600000});
    const sha=(data:Buffer)=>createHash("sha256").update(data).digest("hex");
    const original=sha(source);
    const id=randomUUID(),owner="a".repeat(64);
    const job:Job={pk:owner,sk:"v1#"+id,registration:randomUUID(),attempts:1,phase:"running",created:Date.now(),
      source:{id,startedAt:1,endedAt:seconds*1000+1,rehearsalId:randomUUID(),eventsBytes:100,
        bytes:source.length,mimeType:"audio/"+format}};
    let bytes=0,digest="",puts=0;
    const dir=await mkdtemp(join(tmpdir(),"charts-synthetic-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const probe=join(dir,"probe.m4a");
    t.mock.method(globalThis,"fetch",async(url:string,init:RequestInit)=>{
      const path=new URL(url).pathname;
      assert.equal(new URL(url).host,"notation-charts-rehearsals-fixture.s3.us-east-1.amazonaws.com");
      if(init.method==="GET"){
        assert.equal(path,"/accounts/"+owner+"/rehearsals/"+id+"/recording."+(format==="mp4"?"m4a":format));
        return new Response(new Uint8Array(source),{headers:{"content-length":String(source.length),
          "content-type":job.source.mimeType,"x-amz-meta-charts-capture":job.registration}});
      }
      assert.equal(path,"/accounts/"+owner+"/listening/v1/"+id+"/recording.m4a");
      if(init.method==="PUT"){
        const checksum=createHash("sha256");
        assert.equal(new Headers(init.headers).get("if-none-match"),"*");
        const output=await open(probe,"wx",0o600);
        try{
          for await(const b of init.body as AsyncIterable<Buffer>){
            await output.writeFile(b);
            checksum.update(b);bytes+=b.length;
          }
        }finally{await output.close();}
        puts++;digest=checksum.digest("base64");
        assert.equal(digest,new Headers(init.headers).get("x-amz-checksum-sha256"));
        return new Response(null);
      }
      assert.equal(init.method,"HEAD");
      return new Response(null,{headers:{"content-type":"audio/mp4","content-length":String(bytes),"x-amz-checksum-sha256":digest}});
    });
    const start=Date.now();
    const result=await makePrivateCopy(job);
    const elapsed=(Date.now()-start)/1000;
    assert.equal(sha(source),original);
    assert.equal(puts,1);
    assert.equal(result.damaged,false);
    assert.equal(result.bytes,bytes);
    assert.equal(result.balance,balance);
    const {audioDurationMs,bucketMs,peaks}=result.waveform;
    assert(Math.abs(audioDurationMs-seconds*1000)<100);
    assert(peaks.length<=512&&peaks.length===Math.ceil(audioDurationMs/bucketMs)&&peaks.some(p=>p>20));
    const pcm=Buffer.concat([0,seconds-1].map(at=>{
      const section=execFileSync(ffmpeg,["-v","error","-ss",String(at),"-i",probe,"-t","1","-map","0:a:0","-f","f32le","pipe:1"]);
      // A bounded seek may omit part of the last 1024-sample AAC packet.
      assert(Math.abs(section.length/8-48000)<=1024);
      return section;
    }));
    let left=0,right=0,delta=0;
    for(let i=0;i<pcm.length;i+=8){
      const l=pcm.readFloatLE(i),r=pcm.readFloatLE(i+4);
      left+=l*l;right+=r*r;delta+=(l-r)**2;
    }
    assert(left>200&&right>200);
    if(balance==="centered")assert(Math.abs(left/right-1)<0.01&&delta/left<0.01);
    if(input.includes("580"))assert(delta>left/2);
    t.diagnostic(JSON.stringify({seconds,elapsed,source:source.length,bytes,audioDurationMs,bins:peaks.length,
      balance,ratio:Number((left/right).toFixed(4)),sourceIntact:sha(source)===original}));
  });
}
