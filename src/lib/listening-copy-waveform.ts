import type {SharedWaveform} from "./shared-rehearsal-report";
import {supportsWaveformDecode} from "./rehearsal-waveform";

// AAC-in-MP4 files can be decoded in independently bounded slices. This avoids
// asking Web Audio to allocate the entire PCM of a 90-minute recording on iPad.
export const MAX_MEASURED_WAVEFORM_BYTES=128*1024*1024;
const MAX_METADATA=8*1024*1024,MAX_SAMPLES=400_000;
const MAX_SLICE_BYTES=2*1024*1024,SLICE_SECONDS=20,DECODE_RATE=8000;
type Box={type:string;at:number;data:number;end:number};
type Packet={offset:number;size:number;tick:number;duration:number};
type Track={timescale:number;sampleRate:number;channels:number;description:Uint8Array;packets:Packet[];firstTick:number;endTick:number};
const unsupported=()=>new Error("Cannot safely build a waveform for this M4A format.");
const ascii=(s:string)=>Uint8Array.from(s,c=>c.charCodeAt(0));
const u32=(n:number)=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,n);return a;};
const concat=(...a:Uint8Array[])=>{const b=new Uint8Array(a.reduce((n,v)=>n+v.length,0));let at=0;for(const v of a){b.set(v,at);at+=v.length;}return b;};
function box(type:string,...payload:Uint8Array[]){const p=concat(...payload);return concat(u32(p.length+8),ascii(type),p);}
function full(type:string,versionFlags:number,...payload:Uint8Array[]){return box(type,u32(versionFlags),...payload);}
function text(a:Uint8Array,at:number,n:number){return String.fromCharCode(...a.subarray(at,at+n));}
function num(a:Uint8Array,at:number,n=4){
  if(at<0||at+n>a.length)throw unsupported();
  const v=new DataView(a.buffer,a.byteOffset,a.byteLength);
  if(n===2)return v.getUint16(at);
  if(n===4)return v.getUint32(at);
  if(n===8){const value=Number(v.getBigUint64(at));if(!Number.isSafeInteger(value))throw unsupported();return value;}
  throw unsupported();
}
function children(a:Uint8Array,start:number,end:number):Box[]{
  const out:Box[]=[];
  for(let at=start;at<end;){
    if(out.length>=128||at+8>end)throw unsupported();
    let size=num(a,at),head=8;
    if(size===1){size=num(a,at+8,8);head=16;}
    if(!size)size=end-at;
    if(size<head||size>end-at)throw unsupported();
    out.push({at,type:text(a,at+4,4),data:at+head,end:at+size});at+=size;
  }
  return out;
}
function one(boxes:Box[],type:string){const all=boxes.filter(b=>b.type===type);if(all.length!==1)throw unsupported();return all[0];}
const nested=(a:Uint8Array,b:Box)=>children(a,b.data,b.end);
function readTable(a:Uint8Array,b:Box,width:number):{count:number;at:number}{
  const count=num(a,b.data+4),at=b.data+8;
  if(a[b.data]!==0||count<1||count>MAX_SAMPLES||at+count*width!==b.end)throw unsupported();
  return {count,at};
}
async function metadata(blob:Blob){
  let movie:Uint8Array|undefined;
  const ranges:{start:number;end:number}[]=[];
  for(let at=0,i=0;at<blob.size;i++){
    if(i>=128||at+8>blob.size)throw unsupported();
    const h=new Uint8Array(await blob.slice(at,at+16).arrayBuffer());
    let size=num(h,0),head=8;
    if(size===1){size=num(h,8,8);head=16;}
    if(!size)size=blob.size-at;
    if(size<head||size>blob.size-at)throw unsupported();
    const type=text(h,4,4);
    if(type==="moof")throw unsupported(); // fragmented / encrypted media not demuxed here
    if(type==="moov"){if(movie||size>MAX_METADATA)throw unsupported();movie=new Uint8Array(await blob.slice(at+head,at+size).arrayBuffer());}
    if(type==="mdat")ranges.push({start:at+head,end:at+size});
    at+=size;
  }
  if(!movie||!ranges.length)throw unsupported();
  return {movie,ranges};
}
async function track(blob:Blob,durationMs:number):Promise<Track>{
  const {movie:a,ranges}=await metadata(blob);
  const top=children(a,0,a.length),mvhd=one(top,"mvhd"),trak=one(top,"trak");
  const tr=nested(a,trak),mdia=nested(a,one(tr,"mdia")),hdlr=one(mdia,"hdlr");
  if(text(a,hdlr.data+8,4)!=="soun")throw unsupported();
  const mdhd=one(mdia,"mdhd");
  const timescaleOf=(b:Box)=>{const v=a[b.data];if(v!==0&&v!==1)throw unsupported();return num(a,b.data+(v===1?20:12));};
  const timescale=timescaleOf(mdhd),movieTimescale=timescaleOf(mvhd);
  if(timescale<8000||timescale>96000||!movieTimescale||movieTimescale>1e6)throw unsupported();
  const stbl=nested(a,one(nested(a,one(mdia,"minf")),"stbl"));
  const stsd=one(stbl,"stsd"),entry=one(children(a,stsd.data+8,stsd.end),"mp4a");
  if(num(a,stsd.data+4)!==1||entry.data+28>entry.end||num(a,entry.data+8,2)!==0||entry.end-entry.at>64*1024)throw unsupported();
  const channels=num(a,entry.data+16,2),sampleRate=num(a,entry.data+24)/65536;
  if(channels<1||channels>2||sampleRate!==timescale||sampleRate>48000)throw unsupported();
  const description=a.slice(entry.at,entry.end);
  const stsz=one(stbl,"stsz"),fixed=num(a,stsz.data+4),n=num(a,stsz.data+8);
  if(!n||n>MAX_SAMPLES||stsz.data+12+(fixed?0:n*4)!==stsz.end)throw unsupported();
  const sizes=Array.from({length:n},(_,i)=>fixed||num(a,stsz.data+12+4*i));
  if(sizes.some(v=>v===0||v>65536))throw unsupported();
  const t=readTable(a,one(stbl,"stts"),8);
  const durations:number[]=[];let ticks=0;
  for(let i=0;i<t.count;i++){
    const count=num(a,t.at+8*i),delta=num(a,t.at+8*i+4);
    if(!count||count>n-durations.length||!delta||delta>4096)throw unsupported();
    for(let j=0;j<count;j++){durations.push(delta);ticks+=delta;}
  }
  if(durations.length!==n||ticks/timescale>86401)throw unsupported();
  let firstTick=0,endTick=durationMs*timescale/1000;
  if(tr.some(b=>b.type==="edts")){
    const elst=one(nested(a,one(tr,"edts")),"elst"),v=a[elst.data];
    if((v!==0&&v!==1)||num(a,elst.data+4)!==1)throw unsupported();
    const width=v===1?8:4,at=elst.data+8;
    if(elst.end!==at+2*width+4||num(a,at+2*width)!==65536)throw unsupported();
    const editDuration=num(a,at,width),mediaStart=num(a,at+width,width); // negative/empty edits rejected
    if(mediaStart>ticks||Math.abs(editDuration/movieTimescale*1000-durationMs)>100)throw unsupported();
    firstTick=mediaStart;endTick=firstTick+durationMs*timescale/1000;
  }
  if(endTick>ticks+timescale*.05||endTick<=firstTick||ticks-endTick>timescale*.1)throw unsupported();
  const offsets=stbl.filter(b=>b.type==="stco"||b.type==="co64");if(offsets.length!==1)throw unsupported();
  const width=offsets[0].type==="co64"?8:4,co=readTable(a,offsets[0],width);
  const sc=readTable(a,one(stbl,"stsc"),12);
  const mapping=Array.from({length:sc.count},(_,i)=>({first:num(a,sc.at+12*i),samples:num(a,sc.at+12*i+4),description:num(a,sc.at+12*i+8)}));
  if(mapping[0].first!==1||mapping.some((m,i)=>!m.samples||m.samples>n||m.description!==1||m.first>co.count||(i>0&&m.first<=mapping[i-1].first)))throw unsupported();
  const packets:Packet[]=[];let map=0,index=0,tick=0,lastEnd=0;
  for(let k=1;k<=co.count;k++){
    if(mapping[map+1]?.first===k)map++;
    let offset=num(a,co.at+(k-1)*width,width);
    for(let j=0;j<mapping[map].samples;j++){
      if(index>=n)throw unsupported();
      const size=sizes[index],duration=durations[index++];
      if(offset<lastEnd||!ranges.some(r=>offset>=r.start&&offset+size<=r.end))throw unsupported();
      packets.push({offset,size,tick,duration});tick+=duration;offset+=size;lastEnd=offset;
    }
  }
  if(index!==n)throw unsupported();
  return {timescale,sampleRate,channels,description,packets,firstTick,endTick};
}
const matrix=()=>concat(u32(65536),u32(0),u32(0),u32(0),u32(65536),u32(0),u32(0),u32(0),u32(0x40000000));
/** A tiny self-contained AAC MP4 for one bounded contiguous packet span.
 * No original metadata (artist, tags, edit lists, or other tracks) is copied.
 * The decoder receives overlap/preroll; the caller measures only core samples.
 */
export function packetSlice(track:Track,packets:Packet[],payload:Uint8Array){
  const duration=packets.reduce((n,p)=>n+p.duration,0);
  const ftyp=box("ftyp",ascii("M4A "),u32(0),ascii("M4A isom"));
  const stsd=full("stsd",0,u32(1),track.description);
  const runs:{n:number;d:number}[]=[];
  for(const p of packets){const last=runs.at(-1);if(last&&last.d===p.duration)last.n++;else runs.push({n:1,d:p.duration});}
  const stts=full("stts",0,u32(runs.length),...runs.flatMap(r=>[u32(r.n),u32(r.d)]));
  const stsc=full("stsc",0,u32(1),u32(1),u32(packets.length),u32(1));
  const stsz=full("stsz",0,u32(0),u32(packets.length),...packets.map(p=>u32(p.size)));
  const stco=full("stco",0,u32(1),u32(ftyp.length+8));
  const minf=box("minf",full("smhd",0,u32(0)),box("dinf",full("dref",0,u32(1),full("url ",1))),
    box("stbl",stsd,stts,stsc,stsz,stco));
  const mdia=box("mdia",full("mdhd",0,u32(0),u32(0),u32(track.timescale),u32(duration),u32(0x55c40000)),
    full("hdlr",0,u32(0),ascii("soun"),new Uint8Array(12),ascii("SoundHandler\0")),minf);
  const tkhd=full("tkhd",7,u32(0),u32(0),u32(1),u32(0),u32(duration),new Uint8Array(8),
    u32(0),u32(0x01000000),matrix(),u32(0),u32(0));
  const mvhd=full("mvhd",0,u32(0),u32(0),u32(track.timescale),u32(duration),u32(65536),u32(0x01000000),
    new Uint8Array(8),matrix(),new Uint8Array(24),u32(2));
  return concat(ftyp,box("mdat",payload),box("moov",mvhd,box("trak",tkhd,mdia)));
}

function addPeaks(decoded:AudioBuffer,peaks:number[],bucketMs:number,ptsMs:number,loMs:number,hiMs:number){
  if(decoded.numberOfChannels<1||decoded.numberOfChannels>2||decoded.sampleRate!==DECODE_RATE)throw unsupported();
  for(let c=0;c<decoded.numberOfChannels;c++){
    const samples=decoded.getChannelData(c);
    for(let j=0;j<samples.length;j++){
      const ms=ptsMs+j*1000/decoded.sampleRate;
      if(ms<loMs||ms>=hiMs)continue;
      const bucket=Math.floor(ms/bucketMs),p=Math.abs(samples[j]);
      if(bucket>=0&&bucket<peaks.length&&Number.isFinite(p))peaks[bucket]=Math.max(peaks[bucket],Math.min(255,Math.round(p*255)));
    }
  }
}
// A broken browser decoder must not hold the Save/Share UI indefinitely.
async function decodeSlice(context:OfflineAudioContext,bytes:ArrayBuffer,signal?:AbortSignal):Promise<AudioBuffer>{
  signal?.throwIfAborted();
  let timer:ReturnType<typeof setTimeout>|undefined;
  let abort=()=>{};
  try{
    const guard=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("Waveform decoder timed out.")),15000);
      abort=()=>reject(new Error("Waveform generation canceled."));
      signal?.addEventListener("abort",abort,{once:true});
    });
    return await Promise.race([context.decodeAudioData(bytes),guard]);
  }finally{if(timer!==undefined)clearTimeout(timer);signal?.removeEventListener("abort",abort);}
}
export async function measureListeningCopyWaveform(audio:Blob,durationMs:number,progress?:(percent:number)=>void,signal?:AbortSignal):Promise<SharedWaveform>{
  if(!Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>86_400_000||!audio.size||audio.size>MAX_MEASURED_WAVEFORM_BYTES||
     typeof OfflineAudioContext==="undefined")throw unsupported();
  const started=Date.now(),check=()=>{signal?.throwIfAborted();if(Date.now()-started>5*60_000)throw new Error("Waveform generation took too long.");};
  const bucketMs=Math.ceil(durationMs/512),peaks=Array(Math.ceil(durationMs/bucketMs)).fill(0);
  const context=new OfflineAudioContext(1,1,DECODE_RATE);
  check();
  if(supportsWaveformDecode(durationMs/1000,audio.size)&&durationMs<=60_000){
    const d=await decodeSlice(context,await audio.arrayBuffer(),signal);
    check();if(Math.abs(d.duration*1000-durationMs)>100)throw unsupported();
    addPeaks(d,peaks,bucketMs,0,0,durationMs);
  }else{
    const t=await track(audio,durationMs);
    const ms=(tick:number)=>(tick-t.firstTick)/t.timescale*1000;
    for(let start=0;start<t.packets.length;){
      check();
      const from=Math.max(0,start-2),packets=t.packets;
      const first=packets[from].offset;
      let end=start;
      while(end<packets.length&&packets[end].tick-packets[from].tick<SLICE_SECONDS*t.timescale&&
        packets[end].offset+packets[end].size-first<=MAX_SLICE_BYTES)end++;
      if(end===start)throw unsupported();
      const last=packets[end-1],source=new Uint8Array(await audio.slice(first,last.offset+last.size).arrayBuffer());
      const selected=packets.slice(from,end);
      const payload=new Uint8Array(selected.reduce((s,p)=>s+p.size,0));let at=0;
      for(const p of selected){payload.set(source.subarray(p.offset-first,p.offset-first+p.size),at);at+=p.size;}
      const segment=packetSlice(t,selected,payload);
      const decoded=await decodeSlice(context,segment.buffer as ArrayBuffer,signal);
      check();
      const expected=(last.tick+last.duration-packets[from].tick)/t.timescale;
      if(Math.abs(decoded.duration-expected)>.1)throw unsupported();
      addPeaks(decoded,peaks,bucketMs,ms(packets[from].tick),Math.max(0,ms(packets[start].tick)),Math.min(durationMs,ms(last.tick+last.duration)));
      start=end;progress?.(Math.min(100,Math.round(start/packets.length*100)));
    }
  }
  progress?.(100);
  return {bucketMs,peaks,audioDurationMs:durationMs};
}
