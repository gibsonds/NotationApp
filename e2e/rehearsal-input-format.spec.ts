import {expect,test,type Page} from "@playwright/test";

async function fixture(page:Page,stereo:boolean){
  await page.addInitScript(({stereo})=>{
    const state={stereo,requests:[] as MediaStreamConstraints[],stops:0};
    Object.defineProperty(window,"captureInputFixture",{value:state});
    Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{
      getUserMedia:async(options:MediaStreamConstraints)=>{
        state.requests.push(options);
        // A synthetic capture source (no mic, file, or external audio). Mimic
        // iPad that reports no channelCount and ignores the mono request.
        const ctx=new AudioContext(),merge=ctx.createChannelMerger(2),out=ctx.createMediaStreamDestination();
        const gain=ctx.createGain(),left=ctx.createOscillator(),right=ctx.createOscillator();
        gain.gain.value=.1;left.frequency.value=220;right.frequency.value=440;
        left.connect(gain);gain.connect(merge,0,0);left.start();
        if(state.stereo){const g=ctx.createGain();g.gain.value=.1;right.connect(g);g.connect(merge,0,1);right.start();}
        merge.connect(out);
        await ctx.resume();
        const track=out.stream.getAudioTracks()[0],stop=track.stop.bind(track);
        Object.defineProperty(track,"getSettings",{configurable:true,value:()=>({})});
        Object.defineProperty(track,"stop",{configurable:true,value:()=>{state.stops++;stop();void ctx.close();}});
        return out.stream;
      },
    }});
  },{stereo});
  await page.goto("/");
  await page.getByRole("button",{name:"Record rehearsal",exact:true}).click();
  return page.getByRole("region",{name:"Rehearsal recorder"});
}
async function storedAudio(page:Page){
  return await page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const r=indexedDB.open("charts-rehearsal-v1");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    const take=await new Promise<{id:string;captureHealth:unknown;mimeType:string}[]>((resolve,reject)=>{
      const r=db.transaction("sessions").objectStore("sessions").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    const chunks=await new Promise<{blob:ArrayBuffer}[]>((resolve,reject)=>{
      const r=db.transaction("chunks").objectStore("chunks").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    db.close();
    const ctx=new AudioContext();
    try{
      const a=await ctx.decodeAudioData(await new Blob(chunks.map(c=>c.blob)).arrayBuffer());
      const l=a.getChannelData(0),r=a.numberOfChannels===2?a.getChannelData(1):l;
      let ll=0,rr=0,dd=0;for(let i=0;i<l.length;i++){ll+=l[i]*l[i];rr+=r[i]*r[i];dd+=(l[i]-r[i])**2;}
      return {takes:take,channelCount:a.numberOfChannels,duration:a.duration,levelL:Math.sqrt(ll/l.length),levelR:Math.sqrt(rr/l.length),difference:Math.sqrt(dd/Math.max(ll,rr))};
    }finally{void ctx.close();}
  });
}

test("detects a one-sided encoded take, requires a test, then records centered fallback audio",async({page})=>{
  const panel=await fixture(page,false);
  await panel.getByRole("checkbox",{name:/Everyone agrees/}).check();
  const mode=panel.getByRole("combobox",{name:"Recording mode",exact:true}),start=panel.getByRole("button",{name:/Start rehearsal/});
  await expect(mode).toHaveValue("mono");
  await panel.getByRole("button",{name:"Test microphone (3 seconds)"}).click();
  await expect(panel.getByRole("status")).toContainText("only on the left",{timeout:15_000});
  await expect(start).toBeDisabled();
  await mode.selectOption("center-left");
  await expect(start).toBeDisabled();
  await panel.getByRole("button",{name:"Test microphone (3 seconds)"}).click();
  await expect(panel.getByRole("status")).toContainText(/plays centered|centered mono/,{timeout:15_000});
  await expect(start).toBeEnabled();
  await expect(panel.getByText("Your recordings will appear here.",{exact:false})).toBeVisible();
  await start.click();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).click();
  await expect(panel.getByRole("button",{name:"Stop & save",exact:true})).toBeVisible();
  // Let actual recorder chunks arrive; no wall clock simulation.
  await page.waitForTimeout(3500);
  await panel.getByRole("button",{name:"Stop & save",exact:true}).click();
  await expect(panel.getByText("Take saved on this device.",{exact:false})).toBeVisible();
  const result=await storedAudio(page);
  expect(result.takes).toHaveLength(1);
  expect(result.takes[0].captureHealth).toMatchObject({inputMode:"center-left",inputTest:expect.stringMatching(/mono/)});
  expect(result.duration).toBeGreaterThan(2);
  expect(result.levelL).toBeGreaterThan(.02);expect(result.levelR).toBeGreaterThan(.02);
  expect(result.difference).toBeLessThan(.03);
});
test("keeps real stereo native when the encoded clip verifies distinct left and right signals",async({page})=>{
  const panel=await fixture(page,true);
  await panel.getByRole("checkbox",{name:/Everyone agrees/}).check();
  const mode=panel.getByRole("combobox",{name:"Recording mode",exact:true}),start=panel.getByRole("button",{name:/Start rehearsal/});
  await mode.selectOption("stereo");await expect(start).toBeDisabled();
  await panel.getByRole("button",{name:"Test microphone (3 seconds)"}).click();
  await expect(panel.getByRole("status")).toContainText("Two different encoded channels",{timeout:15_000});
  await expect(start).toBeEnabled();
  await start.click();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).click();
  await expect(panel.getByRole("button",{name:"Stop & save",exact:true})).toBeVisible();
  await page.waitForTimeout(3500);
  await panel.getByRole("button",{name:"Stop & save",exact:true}).click();
  await expect(panel.getByText("Take saved on this device.",{exact:false})).toBeVisible();
  const result=await storedAudio(page);
  expect(result.takes).toHaveLength(1);
  expect(result.takes[0].captureHealth).toMatchObject({inputMode:"stereo",inputTest:"stereo"});
  expect(result.channelCount).toBe(2);
  expect(result.duration).toBeGreaterThan(2);
  expect(result.levelL).toBeGreaterThan(.02);expect(result.levelR).toBeGreaterThan(.02);
  expect(result.difference).toBeGreaterThan(.1);
});
