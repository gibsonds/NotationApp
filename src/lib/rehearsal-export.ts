import {readAudio,readEventLog,recordingExtension,type RehearsalSession} from "./rehearsal-recording";

// Store (not compress) already compressed recordings. Blob parts avoid copying a
// whole take into a JS buffer on an iPad. The conservative archive bound keeps
// the browser from creating an unbounded in-memory backup.
export const MAX_REHEARSAL_EXPORT_BYTES=256*1024*1024;
const MAX_ENTRIES=200;
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  let value=n;
  for(let i=0;i<8;i++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value>>>0;
});
async function crc32(blob:Blob,check:()=>void) {
  let value=0xffffffff;
  for(let offset=0;offset<blob.size;offset+=1024*1024) {
    check();
    const bytes=new Uint8Array(await blob.slice(offset,offset+1024*1024).arrayBuffer());
    for(const byte of bytes)value=(value>>>8)^crcTable[(value^byte)&0xff];
  }
  return (value^0xffffffff)>>>0;
}
function header(size:number,write:(d:DataView)=>void) {
  const data=new Uint8Array(size);write(new DataView(data.buffer));return data;
}
export function rehearsalFileName(s:RehearsalSession) {
  return "Rehearsal-"+new Date(s.startedAt).toISOString().replace(/[:.]/g,"-");
}
export function localExportableTakes(rows:RehearsalSession[],owner:string) {
  return rows.filter(s=>s.owner===owner&&!s.syncedEventsBytes&&s.state!=="recording"&&s.bytes>0);
}
export async function buildRehearsalArchive(
  owner:string,rows:RehearsalSession[],check:()=>void,progress:(done:number,total:number)=>void,
  read={audio:readAudio,log:readEventLog},
):Promise<File> {
  const takes=localExportableTakes(rows,owner).sort((a,b)=>a.startedAt-b.startedAt);
  const count=takes.reduce((n,s)=>n+(s.localAudioRemoved?1:2),0);
  if(!count)throw new Error("No local recordings or logs are available to export.");
  if(count>MAX_ENTRIES||takes.reduce((n,s)=>n+(s.localAudioRemoved?0:s.bytes),0)>MAX_REHEARSAL_EXPORT_BYTES)
    throw new Error("This archive is too large for a safe browser export. Export one rehearsal or individual takes instead.");
  const parts:BlobPart[]=[],directory:BlobPart[]=[];
  const bases=new Set<string>();
  let offset=0,centralBytes=0,done=0;
  const add=async(base:string,extension:string,blob:Blob)=>{
    check();
    const name=base+extension;
    const nameBytes=new TextEncoder().encode(name);
    const size=blob.size;
    if(size<=0||offset+30+nameBytes.length+size+centralBytes+46+nameBytes.length+22>MAX_REHEARSAL_EXPORT_BYTES)
      throw new Error("The archive is too large or contains an empty file. No original has changed.");
    const crc=await crc32(blob,check);check();
    // ZIP32 stored entry; UTF-8 names, fixed DOS date (1980-01-01).
    const local=header(30,d=>{
      d.setUint32(0,0x04034b50,true);d.setUint16(4,20,true);d.setUint16(6,0x800,true);d.setUint16(12,33,true);
      d.setUint32(14,crc,true);d.setUint32(18,size,true);d.setUint32(22,size,true);d.setUint16(26,nameBytes.length,true);
    });
    const central=header(46,d=>{
      d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x800,true);d.setUint16(14,33,true);
      d.setUint32(16,crc,true);d.setUint32(20,size,true);d.setUint32(24,size,true);d.setUint16(28,nameBytes.length,true);d.setUint32(42,offset,true);
    });
    parts.push(local,nameBytes,blob);directory.push(central,nameBytes);
    offset+=local.byteLength+nameBytes.length+size;centralBytes+=central.byteLength+nameBytes.length;
    progress(++done,count);
  };
  for(const take of takes) {
    const stem=rehearsalFileName(take);let base=stem,suffix=2;
    while(bases.has(base))base=stem+"-"+(suffix++);
    bases.add(base);
    if(!take.localAudioRemoved) {
      check();
      const audio=await read.audio(owner,take.id);check();
      if(audio.size!==take.bytes)throw new Error("A local audio file did not match its saved size. Export it individually to inspect it.");
      await add(base,"."+recordingExtension(take.mimeType),audio);
    }
    check();
    await add(base,"-activity.json",await read.log(owner,take.id));
  }
  check();
  const end=header(22,d=>{
    d.setUint32(0,0x06054b50,true);d.setUint16(8,count,true);d.setUint16(10,count,true);
    d.setUint32(12,centralBytes,true);d.setUint32(16,offset,true);
  });
  return new File([...parts,...directory,end],"Charts-rehearsals-"+new Date().toISOString().replace(/[:.]/g,"-")+".zip",{type:"application/zip"});
}
