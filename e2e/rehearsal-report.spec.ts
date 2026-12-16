import {expect,test} from "@playwright/test";

test("a saved rehearsal opens a report with playable clips and local notes",async({page})=>{
  await page.goto("/");
  await page.evaluate(async()=>{
    const open=indexedDB.open("charts-rehearsal-v1",1);
    open.onupgradeneeded=()=>{
      open.result.createObjectStore("sessions",{keyPath:"id"}).createIndex("owner","owner");
      open.result.createObjectStore("chunks",{keyPath:["sessionId","index"]});
      open.result.createObjectStore("events",{keyPath:["sessionId","seq"]});
    };
    const db=await new Promise<IDBDatabase>((ok,fail)=>{open.onsuccess=()=>ok(open.result);open.onerror=()=>fail(open.error);});
    localStorage.setItem("notation-app-songs",JSON.stringify([
      {id:"a",title:"First chart",savedAt:1,score:{id:"a",title:"First chart",composer:"",measures:4,
        staves:[],sections:[{id:"first-verse",label:"Verse 1",lines:[{chords:"Am",lyrics:"First chart verse"}]}]}},
      {id:"b",title:"Second chart",savedAt:1,score:{id:"b",title:"Second chart",composer:"",measures:4,
        staves:[],sections:[{id:"chorus",label:"Chorus",lines:[{chords:"G",lyrics:"Second chart chorus"}]}]}},
    ]));
    const duration=35, rate=8000, frames=duration*rate;
    const wav=new ArrayBuffer(44+frames*2), v=new DataView(wav);
    const tag=(offset:number,s:string)=>[...s].forEach((c,i)=>v.setUint8(offset+i,c.charCodeAt(0)));
    tag(0,"RIFF"); v.setUint32(4,wav.byteLength-8,true); tag(8,"WAVE"); tag(12,"fmt ");
    v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
    v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
    tag(36,"data");v.setUint32(40,frames*2,true);
    for(let i=0;i<frames;i++){
      const k=i%4800;if(k<90)v.setInt16(44+i*2,Math.round(10000*Math.sin(k*.9)*(1-k/90)),true);
    }
    const sessionId="test-take", startedAt=Date.now()-35000;
    const tx=db.transaction(["sessions","chunks","events"],"readwrite");
    tx.objectStore("sessions").put({id:sessionId,owner:"local-device",startedAt,endedAt:startedAt+35000, mimeType:"audio/wav",bitrate:128000,state:"complete",bytes:wav.byteLength,chunks:1,autoBackup:false});
    tx.objectStore("chunks").put({sessionId,index:0,blob:wav});
    [
      {kind:"chart",elapsedMs:0,title:"Rehearsal Setlist",chartId:"list"},
      {kind:"chart",elapsedMs:1000,title:"First chart",chartId:"a"},
      {kind:"chart",elapsedMs:19000,title:"Second chart",chartId:"b"},
      {kind:"marker",elapsedMs:24000,title:"Second chart",chartId:"b",sectionId:"chorus",sectionLabel:"Chorus"},
      {kind:"stop",elapsedMs:35000},
    ].forEach((event,seq)=>tx.objectStore("events").put({...event,seq,sessionId,wallTime:startedAt+event.elapsedMs}));
    const olderId="test-older-take", olderAt=startedAt-86400000;
    tx.objectStore("sessions").put({id:olderId,owner:"local-device",startedAt:olderAt,endedAt:olderAt+35000,mimeType:"audio/wav",bitrate:128000,state:"complete",bytes:wav.byteLength,chunks:1,autoBackup:false});
    tx.objectStore("chunks").put({sessionId:olderId,index:0,blob:wav});
    [{kind:"chart",elapsedMs:5000,title:"First chart",chartId:"a"},{kind:"stop",elapsedMs:35000}]
      .forEach((event,seq)=>tx.objectStore("events").put({...event,seq,sessionId:olderId,wallTime:olderAt+event.elapsedMs}));
    await new Promise<void>((ok,fail)=>{tx.oncomplete=()=>ok();tx.onerror=()=>fail(tx.error);});db.close();
  });
  await page.reload();
  await page.getByRole("button",{name:"Rehearsal recorder"}).click();
  await page.getByRole("button",{name:"Rehearsal report",exact:true}).first().click();
  const report=page.getByRole("dialog",{name:"Rehearsal report"});
  await expect(report.getByRole("heading",{name:"Rehearsal report"})).toBeVisible();
  const bounds=await report.boundingBox();
  expect(bounds?.height).toBeGreaterThan((page.viewportSize()?.height??720)-3);
  expect(bounds?.width).toBeGreaterThan((page.viewportSize()?.width??1280)-3);
  await expect(page.getByText("First chart · 0:18",{exact:true})).toBeVisible();
  await expect(page.getByText("Second chart · 0:16",{exact:true})).toBeVisible();
  await expect(page.getByText("Rehearsal Setlist · 0:01",{exact:true})).toHaveCount(0);
  const a=page.locator("audio");
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).readyState)).toBeGreaterThan(0);
  const waveform=page.getByRole("slider",{name:"Seek in rehearsal recording"});
  await expect(report.locator("svg rect").first()).toBeVisible();
  await expect(report.getByText(/No playing confirmed yet/)).toBeVisible();
  await waveform.fill("2");
  await report.getByRole("button",{name:"Mark song start at playhead"}).click();
  await waveform.fill("12");
  await report.getByRole("button",{name:"Save song through playhead"}).click();
  await expect(report.getByText("First chart · 0:10 played",{exact:true})).toBeVisible();
  await expect(report.getByText("Second chart · 0:16 played",{exact:true})).toHaveCount(0);
  await report.getByRole("button",{name:"Scrub First chart"}).click();
  await report.getByRole("slider",{name:"Seek in First chart"}).fill("4");
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(6);
  await report.getByLabel("Note type").selectOption("Spoken comment");
  await report.getByLabel("Note at playback position").fill("Agree on the intro.");
  await report.getByRole("button",{name:"Save timestamped note"}).click();
  await expect(report.getByRole("region",{name:"Songs played and spoken comments"}).getByText("Agree on the intro.")).toBeVisible();
  await waveform.fill("5");
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(5);
  await page.getByRole("button",{name:/0:24 Second chart/}).click();
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeGreaterThanOrEqual(20);
  await page.getByRole("button",{name:"Estimate tempo on this device"}).click();
  await expect(page.getByText(/100(\/\d+)? BPM/).first()).toBeVisible();
  await page.getByLabel("Note type").selectOption("Change");
  await page.getByLabel("Note at playback position").fill("Try the new last line");
  await page.getByRole("button",{name:"Save timestamped note"}).click();
  await page.getByRole("button",{name:"Back to recordings"}).click();
  await page.getByRole("button",{name:"Rehearsal report",exact:true}).first().click();
  await expect(page.getByText("Try the new last line",{exact:false})).toBeVisible();
  await expect(report.getByText("First chart · 0:10 played",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:/Open .* rehearsal at 0:05/}).click();
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(5);
  await expect(report.getByText("First chart · 0:30",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:/Open .* rehearsal at 0:01/}).click();
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(1);
  await waveform.fill("24");
  await report.getByRole("button",{name:"Add chart annotation",exact:true}).click();
  const annotation=page.getByRole("dialog",{name:"Add private chart note"});
  await expect(annotation.getByText("Second chart · Chorus · Take 0:24",{exact:true})).toBeVisible();
  await annotation.getByLabel("Note at this point in the recording").fill("Keep the second chorus quiet");
  await annotation.getByRole("button",{name:"Save note",exact:true}).click();
  await expect(annotation).toHaveCount(0);
  await page.getByRole("button",{name:"Back to rehearsal report",exact:true}).click();
  await expect.poll(()=>a.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(24);
});
