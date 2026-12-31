import {expect,test} from "@playwright/test";
import {readFileSync} from "node:fs";

test.skip(!process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID,"Run with synthetic OAuth environment variables");
test("persistent management queues all unsynced takes, retries only unfinished work and exports original ZIP",async({page,browserName})=>{
  const owner="test-user",host="https://notation-charts-rehearsals-fixture.s3.us-east-1.amazonaws.com";
  const prefix=host+"/accounts/"+"a".repeat(64)+"/rehearsals/";
  const takeIds=["10000000-0000-4000-8000-000000000001","10000000-0000-4000-8000-000000000002","10000000-0000-4000-8000-000000000003"];
  const fixture=readFileSync("e2e/fixtures/listening-copy-silence.m4a");
  const start=Date.now()-30000,receipts=new Map<string,Record<string,unknown>>();
  // Older/newer catalog records make the manager long enough to test
  // preserving a genuinely scrolled list when a nested report closes.
  for(let i=0;i<8;i++){
    const id="20000000-0000-4000-8000-00000000000"+i;
    receipts.set(id,{id,rehearsalId:id,startedAt:start+20000+i,endedAt:start+23000+i,bytes:fixture.length,mimeType:"audio/mp4",eventsBytes:100});
  }
  const writes:string[]=[],stages:string[]=[];
  const cors={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,PUT,OPTIONS","access-control-allow-headers":"*","access-control-expose-headers":"content-length,content-type"};
  let failFirst=true,releaseFirst!:()=>void,firstStarted=false;
  const firstGate=new Promise<void>(resolve=>{releaseFirst=resolve;});
  await page.addInitScript(()=>{
    localStorage.setItem("notation-app-auth",JSON.stringify({access_token:"fixture-token",expires_at:Date.now()+3600000,claims:{sub:"test-user"}}));
    localStorage.setItem("notation-app-active-songbook","book-a");
    // Exercise the native save flow without sending private files anywhere.
    Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>true});
    Object.defineProperty(navigator,"share",{configurable:true,value:async({files}:{files:File[]})=>{
      (window as unknown as {fixtureShare:{name:string;size:number}}).fixtureShare={name:files[0].name,size:files[0].size};
    }});
  });
  await page.route(host+"/**",async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    const [,id,file]=url.pathname.match(/\/rehearsals\/([^/]+)\/([^/]+)$/)??[];
    if(req.method()==="PUT"){
      expect(req.headers()).not.toHaveProperty("authorization");
      expect(req.headers()).not.toHaveProperty("cookie");
      writes.push(id+":"+file);
      if(id===takeIds[0]&&file==="recording.m4a"&&failFirst){
        firstStarted=true;await firstGate;failFirst=false;
        return route.fulfill({status:503,headers:cors});
      }
      return route.fulfill({status:200,headers:cors});
    }
    return route.fulfill({status:404,headers:cors});
  });
  await page.route("http://127.0.0.1:9999/**",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    const respond=(json:unknown,status=200)=>route.fulfill({status,headers:cors,json});
    if(path==="/me")return respond({sub:owner,memberships:[{songbookId:"book-a",name:"Personal",role:"owner"}]});
    if(path.endsWith("/songs"))return respond({songs:[]});
    if(!path.startsWith("/rehearsals/"))return respond({},404);
    const body=req.postDataJSON() as Record<string,unknown>;
    if(body.catalog)return respond({reports:[...receipts.values()]});
    const id=path.split("/")[2];
    if(body.share==="status")return respond({active:false});
    if(body.reportReceipt){
      stages.push(id+":receipt");
      receipts.set(id,{id,rehearsalId:id,startedAt:body.startedAt,endedAt:body.endedAt,bytes:body.bytes,mimeType:body.mimeType,eventsBytes:100});
      return respond({ready:true});
    }
    if(body.verifyOnly)return respond({saved:true});
    if(body.kind==="audio"||body.kind==="events"){
      stages.push(id+":"+String(body.kind));
      return respond({saved:false,url:prefix+id+"/"+(body.kind==="audio"?"recording.m4a":"activity.json"),headers:{"content-type":body.mimeType,"if-none-match":"*"}});
    }
    return respond({},404);
  });
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Rehearsals",exact:true})).toBeVisible();
  await page.evaluate(async({takeIds,bytes,start})=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const req=indexedDB.open("charts-rehearsal-v1",1);
      req.onupgradeneeded=()=>{
        req.result.createObjectStore("sessions",{keyPath:"id"}).createIndex("owner","owner");
        req.result.createObjectStore("chunks",{keyPath:["sessionId","index"]});
        req.result.createObjectStore("events",{keyPath:["sessionId","seq"]});
      };
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const tx=db.transaction(["sessions","chunks","events"],"readwrite");
    for(const [i,id] of takeIds.entries()){
      tx.objectStore("sessions").put({id,owner:"account:test-user",rehearsalId:id,state:"complete",startedAt:start+i*5000,endedAt:start+i*5000+3000,bytes:bytes.length,chunks:1,bitrate:160000,mimeType:"audio/mp4",autoBackup:false,...i===2?{cloud:"saved"}:{}});
      tx.objectStore("chunks").put({sessionId:id,index:0,blob:new Uint8Array(bytes).buffer});
      tx.objectStore("events").put({sessionId:id,seq:0,elapsedMs:0,wallTime:start+i*5000,kind:"chart",title:"Synthetic chart"});
    }
    await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});
    db.close();
  },{takeIds,bytes:[...fixture],start});
  await page.reload();
  await page.getByRole("button",{name:"Rehearsals",exact:true}).click();
  const manager=page.getByRole("dialog",{name:"Rehearsals",exact:true});
  await expect(manager.getByRole("button",{name:"Back up all (3)"})).toBeVisible();
  const box=await manager.boundingBox();expect(box?.width).toBe(await page.evaluate(()=>window.innerWidth));
  await manager.getByRole("button",{name:"Back up all (3)"}).click();
  await expect.poll(()=>firstStarted).toBeTruthy();
  await expect(manager.getByText(/Uploading audio…/)).toBeVisible();
  await expect(manager.getByText(/Queued/)).toHaveCount(2);
  expect(writes).toEqual([takeIds[0]+":recording.m4a"]);
  // Reviewing a take must not dismiss/reset the manager or the queue.
  const lastReport=manager.getByRole("button",{name:"Rehearsal report",exact:true}).last();
  await lastReport.scrollIntoViewIfNeeded();
  const beforeReview=await manager.evaluate(d=>d.scrollTop);
  expect(beforeReview).toBeGreaterThan(0);
  await lastReport.click();
  const report=page.getByRole("dialog",{name:"Rehearsal report",exact:true});
  await expect(report).toBeVisible();
  await report.getByRole("button",{name:"Back to recordings",exact:true}).click();
  await expect(manager).toBeVisible();
  await expect(manager.getByText("Backup queue running",{exact:false})).toBeVisible();
  expect(Math.abs(await manager.evaluate(d=>d.scrollTop)-beforeReview)).toBeLessThan(5);
  releaseFirst();
  await expect(manager.getByText(/Backup finished: 2 saved, 1 failed, 0 not attempted/)).toBeVisible();
  await expect(manager.getByRole("button",{name:"Retry backup",exact:true})).toBeEnabled();
  expect(writes).toEqual([takeIds[0]+":recording.m4a",takeIds[1]+":recording.m4a",takeIds[1]+":activity.json"]);
  expect(stages).toContain(takeIds[2]+":receipt");
  expect(stages).not.toContain(takeIds[2]+":audio");
  await manager.getByRole("button",{name:"Retry backup",exact:true}).click();
  await expect(manager.getByText(/Backup finished: 1 saved, 0 failed, 0 not attempted/)).toBeVisible();
  await expect(manager.getByRole("button",{name:"Back up all (0)"})).toBeDisabled();
  await expect(manager.getByRole("button",{name:"Prepare audio file"})).toHaveCount(3);
  await manager.getByRole("button",{name:"Prepare all local files (ZIP)"}).click();
  const save=page.getByRole("dialog",{name:"Save rehearsal file"});
  await expect(save).toBeVisible();
  await expect(save.getByText(/Charts-rehearsals-.*\.zip/)).toBeVisible();
  await save.getByRole("button",{name:"Share / Save to Files"}).click();
  await expect(save.getByRole("status").filter({hasText:"Share sheet finished"})).toBeVisible();
  const shared=await page.evaluate(()=> (window as unknown as {fixtureShare:{name:string;size:number}}).fixtureShare);
  expect(shared.name).toMatch(/^Charts-rehearsals-.*\.zip$/);
  expect(shared.size).toBeGreaterThan(3*fixture.length);
  if(browserName==="chromium"){
    const event=page.waitForEvent("download");
    await save.getByRole("button",{name:"Download",exact:true}).click();
    const dl=await event,path=await dl.path();
    const zip=readFileSync(path!);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt32LE(zip.length-22)).toBe(0x06054b50);
    expect(zip.readUInt16LE(zip.length-12)).toBe(6);
  }
  await save.getByRole("button",{name:"Back (Esc)",exact:true}).click();
  await expect(manager).toBeVisible();
  await expect(manager.getByRole("button",{name:"Open save options for prepared file"})).toBeVisible();
  await manager.getByRole("button",{name:"Close (Esc)",exact:true}).click();
  await expect(page.getByRole("button",{name:"Rehearsals",exact:true})).toBeVisible();
  // Open the same library from the actual Perform view, retaining the chart.
  await page.evaluate(()=>{
    const key="notation-app-store:test-user:book-a";
    const saved=JSON.parse(localStorage.getItem(key)??'{"state":{},"version":9}');
    const score={id:"manager-perform",title:"Synthetic performance chart",composer:"",tempo:120,timeSignature:"4/4",keySignature:"C",measures:4,staves:[],
      sections:[{id:"v",label:"Verse",lines:[{chords:"| C | G |",lyrics:"Fixture line"}]}]};
    saved.state={...saved.state,score,history:[score],historyIndex:0,uiState:{...saved.state.uiState,performMode:true,currentSongId:null,annotationMode:false}};
    localStorage.setItem(key,JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.getByRole("button",{name:"Edit (exit perform mode)"})).toBeVisible();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).click();
  await page.getByRole("region",{name:"Rehearsal recorder",exact:true}).getByRole("button",{name:"Manage rehearsals",exact:true}).click();
  await expect(manager).toBeVisible();
  await manager.getByRole("button",{name:"Close (Esc)",exact:true}).click();
  await expect(page.getByRole("button",{name:"Edit (exit perform mode)"})).toBeVisible();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).click();
  await page.getByRole("region",{name:"Rehearsal recorder",exact:true}).getByRole("button",{name:"Export activity log",exact:true}).first().click();
  await expect(save).toBeVisible();
  await expect(save.getByText(/Rehearsal-.*-activity\.json/)).toBeVisible();
  await save.getByRole("button",{name:"Back (Esc)",exact:true}).click();
  await expect(manager).toBeVisible();
});
