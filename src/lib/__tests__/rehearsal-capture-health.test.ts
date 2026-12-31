import {expect,it} from "vitest";
import {captureChannelText,captureDurationMismatch,createCaptureHealth} from "../rehearsal-capture-health";
it("warns and stops silent stalls but distinguishes received versus committed chunks",()=>{
  const h=createCaptureHealth(2,0);
  h.received(5000,5000);h.committed(5050,5000);
  expect(h.check(24000,false,false).warning).toBe("");
  expect(h.check(25000,false,false).warning).toContain("Waiting");
  expect(h.check(40000,false,false).fatal).toBe(true);
  expect(h.snapshot()).toMatchObject({lastReceivedMs:5000,lastCommittedMs:5000,warning:expect.stringContaining("stopped")});
  const j=createCaptureHealth(2,0);j.received(5000,5000);j.received(30000,30000);
  expect(j.check(35000,false,false)).toMatchObject({fatal:true,warning:"Audio stopped saving to this device."});
});
it("allows pause, resumed chunks, background batching, and foreground recovery grace",()=>{
  const h=createCaptureHealth(1,0);
  h.pause(5000);expect(h.check(80000,false,false).fatal).toBe(false);
  h.resume(80000);expect(h.check(90000,false,false).warning).toBe("");
  h.visibility(90000,true);expect(h.check(300000,false,true)).toMatchObject({fatal:false,warning:expect.stringContaining("background")});
  h.visibility(300000,false);expect(h.check(301000,false,true).fatal).toBe(false);
  h.received(308000,30000);h.committed(308100,30000);
  expect(h.check(315000,false,false).warning).toBe("");
});
it("warns separately for a persistently silent stereo channel but not mono or quiet room",()=>{
  const stereo=createCaptureHealth(2,0),mono=createCaptureHealth(1,0);
  for(let t=0;t<=6000;t+=250){
    stereo.meter(t,t,[.1,0]);mono.meter(t,t,[.1,0]);
  }
  expect(stereo.check(6000,false,true).channelWarning).toContain("channel 2");
  expect(mono.check(6000,false,true).channelWarning).toBe("");
  stereo.meter(6250,6250,[.1,.1]);
  expect(stereo.check(6250,false,true).channelWarning).toBe("");
  expect(captureChannelText(1)).toContain("mono (1 channel)");
  expect(captureChannelText(undefined)).toContain("unknown");
  expect(captureDurationMismatch(4853000,969000)).toBe(true);
  expect(captureDurationMismatch(60000,59000)).toBe(false);
});
it("does not suppress a one-sided stereo input when browser channel count is unknown",()=>{
  const h=createCaptureHealth(undefined,0,"stereo","stereo");
  for(let t=0;t<=6000;t+=250)h.meter(t,t,[.1,0]);
  expect(h.check(6000,false,true)).toMatchObject({channelWarning:expect.stringContaining("channel 2"),signal:"L: signal · R: no recent signal"});
  expect(h.snapshot()).toMatchObject({requestedChannels:2,inputMode:"stereo",inputTest:"stereo"});
  expect(captureChannelText(undefined,"mono")).toContain("Requested native mono");
  const mono=createCaptureHealth(undefined,0,"mono");
  for(let t=0;t<=6000;t+=250)mono.meter(t,t,[.1,0]);
  expect(mono.check(6000,false,true).channelWarning).toBe("");
  expect(mono.snapshot().requestedChannels).toBe(1);
});
