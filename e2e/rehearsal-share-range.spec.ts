import {expect,test} from "@playwright/test";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import type {AddressInfo} from "node:net";

test("seeks late in an opaque 92 MiB rehearsal using bounded 206 audio ranges",async({page})=>{
  const audioBytes=92*1024*1024+44, rate=16000, late=5000;
  const token="A".repeat(43);
  const allowed:{start:number;end:number}[]=[];
  let revoked=false;
  const header=Buffer.alloc(44);
  header.write("RIFF",0);header.writeUInt32LE(audioBytes-8,4);header.write("WAVEfmt ",8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(8000,24);header.writeUInt32LE(rate,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);
  header.write("data",36);header.writeUInt32LE(audioBytes-44,40);
  const server=createServer((req,res)=>{
    if(req.url==="/shared-rehearsal/playback-worker.js"){
      res.setHeader("content-type","text/javascript");
      res.end(readFileSync("public/shared-rehearsal/playback-worker.js"));return;
    }
    if(req.url==="/shared-rehearsal/"){
      res.setHeader("content-type","text/html");
      res.end(`<audio controls muted preload="metadata"></audio><script>
      (async()=>{
      await navigator.serviceWorker.register("/shared-rehearsal/playback-worker.js");
      if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener("controllerchange",resolve,{once:true}));
      const channel=new MessageChannel();
      channel.port1.onmessage=e=>{
        if(e.data===true){document.querySelector("audio").src="/shared-rehearsal/media/0";document.body.dataset.ready="true";}
      };
      navigator.serviceWorker.controller.postMessage({type:"open",api:"/rehearsals/shared-listen/backup",token:${JSON.stringify(token)},
       takes:[{bytes:${audioBytes},mimeType:"audio/wav"}],expiresAt:Date.now()+90000},[channel.port2]);
      })().catch(e=>document.body.textContent=e.message)
      </script>`);return;
    }
    if(req.url==="/rehearsals/shared-listen/backup"&&req.method==="POST"){
      let s="";
      req.on("data",chunk=>s+=chunk);
      req.on("end",()=>{
        const {token:given,start,end,take}=JSON.parse(s);
        if(given!==token||revoked||take!==0){res.statusCode=404;res.end();return;}
        if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>=audioBytes||end-start+1>4*1024*1024){res.statusCode=416;res.end();return;}
        allowed.push({start,end});
        const out=Buffer.alloc(end-start+1);
        if(start<44)header.copy(out,0,start,Math.min(44,end+1));
        res.writeHead(206,{"content-type":"audio/wav","content-length":String(out.length),
         "content-range":`bytes ${start}-${end}/${audioBytes}`});
        res.end(out);
      });return;
    }
    res.statusCode=404;res.end();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
    const origin="http://127.0.0.1:"+(server.address() as AddressInfo).port;
    await page.goto(origin+"/shared-rehearsal/");
    await expect.poll(()=>page.locator("audio").evaluate((el:HTMLAudioElement)=>el.readyState)).toBeGreaterThan(0);
    const headers=await page.evaluate(async()=>{
      const response=await fetch("/shared-rehearsal/media/0",{headers:{Range:"bytes=0-1"}});
      return [response.status,response.headers.get("content-range"),(await response.arrayBuffer()).byteLength];
    });
    expect(headers).toEqual([206,`bytes 0-1/${audioBytes}`,2]);
    await page.locator("audio").evaluate(async (el:HTMLAudioElement,time)=>{el.currentTime=time;void el.play().catch(()=>{});},late);
    await expect.poll(()=>allowed.some(chunk=>chunk.start>=75*1024*1024)).toBe(true);
    await expect.poll(()=>page.locator("audio").evaluate((el:HTMLAudioElement)=>el.currentTime)).toBeGreaterThan(late+.1);
    revoked=true;
    const expired=await page.evaluate(async()=> (await fetch("/shared-rehearsal/media/0",{headers:{Range:"bytes=80000000-80000001"}})).status);
    expect(expired).toBe(404);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
