// Loaded only by the isolated worker, never the request Lambda. No source
// filenames, labels, bucket URLs or credentials are given to the decoder.
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdtemp,open,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {HttpRequest} from "@smithy/core/protocols";
import {listeningKey,rehearsalOrigin,validateBackup} from "./rehearsal-backup";
import {sourceObject,type Job} from "./rehearsal-capture";

const rate=48000;
const limit=512*1024*1024;
const demuxers=new Map([["audio/mp4","mov"],["audio/webm","matroska"],["audio/ogg","ogg"]]);
type Levels={frames:number;left:number;right:number;cross:number;peak:number;sumPeak:number;differencePeak:number;bucketMs:number;peaks:number[]};

// Stream stereo PCM in bounded memory. Use actual decoded frames even for
// fragmented containers with an absent or misleading duration header.
export function meter(){
  const data:Levels={frames:0,left:0,right:0,cross:0,peak:0,sumPeak:0,differencePeak:0,bucketMs:250,peaks:[]};
  let carry=Buffer.alloc(0);
  return {
    write(chunk:Buffer){
      const buffer=carry.length?Buffer.concat([carry,chunk]):chunk;
      const end=buffer.length-buffer.length%8;
      for(let i=0;i<end;i+=8){
        const l=buffer.readFloatLE(i),r=buffer.readFloatLE(i+4);
        const peak=Math.max(Math.abs(l),Math.abs(r));
        if(!Number.isFinite(peak)||peak>32||data.frames>=rate*86400)throw Error("Invalid media.");
        data.left+=l*l;data.right+=r*r;data.cross+=l*r;
        data.peak=Math.max(data.peak,peak);
        data.sumPeak=Math.max(data.sumPeak,Math.abs(l+r));
        data.differencePeak=Math.max(data.differencePeak,Math.abs(l-r));
        let index=Math.floor(data.frames/(rate/1000*data.bucketMs));
        if(index>=512){
          data.bucketMs*=2;
          data.peaks=Array.from({length:256},(_,j)=>Math.max(data.peaks[j*2],data.peaks[j*2+1]));
          index=256;
        }
        data.peaks[index]=Math.max(data.peaks[index]??0,peak);
        data.frames++;
      }
      carry=Buffer.from(buffer.subarray(end));
    },
    finish(){
      if(carry.length||data.frames<rate/1000)throw Error("No decodable audio.");
      return data;
    },
  };
}

export function mixFor(levels:Levels){
  const {left,right,cross,peak}=levels;
  // Preserve stereo within 3 dB. For imbalanced inputs, center both
  // channels, retaining quiet passages. Reverse strongly negative polarity
  // before summing so an inverted pair doesn't cancel.
  const loud=Math.max(left,right),quiet=Math.min(left,right);
  const center=loud>0&&quiet<loud/2;
  const sign=cross < -0.5*Math.sqrt(left*right)?"-":"+";
  // Restore the level of the stronger channel after downmixing, with
  // headroom for the AAC encoder. Never normalize silence or boost noise.
  const mixedPeak=(sign==="-"?levels.differencePeak:levels.sumPeak)/2;
  const gain=(center?Math.min(2,Math.min(peak,0.88)/Math.max(0.001,mixedPeak)):
    Math.min(1,0.88/Math.max(0.001,peak))).toFixed(6);
  const mix=center?"0.5*c0"+sign+"0.5*c1":"";
  return {balance:peak<0.0001?"silent":center?"centered":"stereo",
    filter:"aformat=sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB,"+
      (center?"pan=stereo|c0="+mix+"|c1="+mix+",":"")+"volume="+gain};
}

async function decode(file:string,format:string,output?:{filter:string;path:string}){
  const fd=await open(file,"r");
  const levels=meter();
  let damaged=false;
  try{
    // A seekable fd supports tail-moov M4A without allowing file:, network
    // protocols, playlists or arbitrary demuxers. The layer is operator-pinned.
    const processMedia=spawn(process.env.REHEARSAL_FFMPEG??"/opt/bin/ffmpeg",[
      "-nostdin","-hide_banner","-v","error","-max_alloc","67108864","-filter_threads","1","-threads","1",
      "-protocol_whitelist","fd","-fd","3","-f",format,"-i","fd:","-map","0:a:0",
      "-vn","-sn","-dn","-map_metadata","-1","-map_chapters","-1","-threads","1","-t","86401",
      ...(output?["-af",output.filter,"-c:a","aac","-b:a","128k","-fs",String(limit),
        "-movflags","+faststart","-f","mp4","-n",output.path]:
        ["-ac","2","-ar",String(rate),"-f","f32le","pipe:1"]),
    ],{stdio:["ignore","pipe","pipe",fd.fd],env:{LANG:"C"},timeout:360000,killSignal:"SIGKILL"});
    const stopped=new Promise<void>((resolve,reject)=>{
      processMedia.once("error",()=>reject(Error("Decoder unavailable.")));
      processMedia.once("close",code=>code===0?resolve():reject(Error("Audio processing failed.")));
    });
    processMedia.stderr!.on("data",()=>{damaged=true;}); // never log private metadata
    try{
      await Promise.all([stopped,(async()=>{
        for await(const chunk of processMedia.stdout!)levels.write(chunk);
      })()]);
    }catch(error){processMedia.kill("SIGKILL");await stopped.catch(()=>{});throw error;}
    return {levels:output?undefined:levels.finish(),damaged};
  }finally{await fd.close();}
}

async function publish(job:Job,file:string,bytes:number){
  const {hostname,signer}=rehearsalOrigin();
  const path="/"+listeningKey(job.pk,job.source.id);
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(file))hash.update(chunk);
  const digest=hash.digest();
  const checksum=digest.toString("base64");
  const headers={host:hostname,"content-length":String(bytes),"content-type":"audio/mp4","if-none-match":"*",
    "x-amz-content-sha256":digest.toString("hex"),"x-amz-checksum-sha256":checksum};
  const put=await signer.sign(new HttpRequest({method:"PUT",protocol:"https:",hostname,path,headers}));
  const url="https://"+hostname+path;
  const init={method:"PUT",body:createReadStream(file),duplex:"half" as const,headers:put.headers,
    redirect:"error" as const,signal:AbortSignal.timeout(120000)};
  const response=await fetch(url,init);
  await response.body?.cancel();
  if(!response.ok&&response.status!==412)throw Error("Listening copy upload failed.");
  // A previous worker may have written successfully before dying. Never
  // overwrite or adopt different bytes just because the key already exists.
  const head=await signer.sign(new HttpRequest({method:"HEAD",protocol:"https:",hostname,path,
    headers:{host:hostname,"x-amz-checksum-mode":"ENABLED"}}));
  const verified=await fetch(url,{method:"HEAD",headers:head.headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  if(verified.status!==200||verified.headers.get("content-length")!==String(bytes)||
    verified.headers.get("content-type")!=="audio/mp4"||verified.headers.get("x-amz-checksum-sha256")!==checksum)
    throw Error("Listening copy verification failed.");
}

export async function makePrivateCopy(job:Job){
  const format=demuxers.get(job.source.mimeType);
  if(!format)throw Error("Unsupported recording.");
  const dir=await mkdtemp(join(tmpdir(),"charts-"));
  const input=join(dir,"source"),output=join(dir,"copy.m4a");
  try{
    const res=await sourceObject(job,"audio","GET");
    const reader=res.body!.getReader();
    const fd=await open(input,"wx",0o600);
    let received=0;
    try{
      for(;;){
        const {done,value}=await reader.read();if(done)break;
        received+=value.byteLength;
        if(received>job.source.bytes)throw Error("Source exceeded its receipt.");
        await fd.writeFile(value);
      }
    }finally{await fd.close();await reader.cancel();}
    if(received!==job.source.bytes)throw Error("Source length mismatch.");
    const source=await decode(input,format);
    const {balance,filter}=mixFor(source.levels!);
    const encoded=await decode(input,format,{path:output,filter});
    const bytes=(await stat(output)).size;
    validateBackup(job.source.id,{kind:"audio",mimeType:"audio/mp4",bytes});
    const copy=await decode(output,"mov");
    const {frames,peaks,bucketMs,left,right}=copy.levels!;
    // AAC may pad a frame. Never publish a truncated transcode or claim
    // trailing padding as captured time. Check the actual output channels.
    if(copy.damaged||Math.abs(frames-source.levels!.frames)>2048||
      balance!=="silent"&&(Math.max(left,right)===0||Math.min(left,right)<Math.max(left,right)*0.45))
      throw Error("Listening copy quality check failed.");
    const audioDurationMs=Math.floor(Math.min(frames,source.levels!.frames)*1000/rate);
    await publish(job,output,bytes);
    return {bytes,balance,damaged:source.damaged||encoded.damaged,
      waveform:{audioDurationMs,bucketMs,peaks:peaks.slice(0,Math.ceil(audioDurationMs/bucketMs)).map(p=>Math.min(255,Math.round(p*255)))}};
  }finally{
    // Only the unique scratch directory created above. The archive is read-only.
    await rm(dir,{recursive:true,force:true});
  }
}
