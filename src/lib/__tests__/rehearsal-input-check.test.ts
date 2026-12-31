import {expect,it,vi} from "vitest";
import {checkMatchesMode,describeInputCheck,inspectRecordedChannels,prepareRecordingInput} from "../rehearsal-input-check";
import {rehearsalAudioConstraints} from "../rehearsal-input";
const audio=(...channels:Float32Array[])=>({numberOfChannels:channels.length,length:channels[0].length,getChannelData:(i:number)=>channels[i]});
const tone=(period:number,amplitude=.2)=>Float32Array.from({length:1000},(_,i)=>amplitude*Math.sin(i/period));
const left=tone(2),right=tone(3),silent=tone(2,0),veryQuiet=tone(3,.0001);
it("measures the decoded clip instead of trusting browser channel count or requested stereo",()=>{
  expect(inspectRecordedChannels(audio(left))).toMatchObject({kind:"mono",channels:1});
  expect(inspectRecordedChannels(audio(left,silent))).toMatchObject({kind:"left-only",leftDb:-17,rightDb:-180});
  expect(inspectRecordedChannels(audio(silent,right))).toMatchObject({kind:"right-only"});
  expect(inspectRecordedChannels(audio(left,veryQuiet))).toMatchObject({kind:"left-only"});
  expect(inspectRecordedChannels(audio(tone(2,.03),tone(3,.001)))).toMatchObject({kind:"left-only"});
  expect(inspectRecordedChannels(audio(left,left))).toMatchObject({kind:"dual-mono"});
  expect(inspectRecordedChannels(audio(left,right))).toMatchObject({kind:"stereo"});
  expect(inspectRecordedChannels(audio(veryQuiet,silent))).toMatchObject({kind:"quiet"});
  expect(inspectRecordedChannels(audio(left,left,right))).toMatchObject({kind:"unsupported"});
});
it("requires actual stereo versus duplicate mono, and treats centering as a tested fallback",()=>{
  const actualStereo=inspectRecordedChannels(audio(left,right)),broken=inspectRecordedChannels(audio(left,silent)),center=inspectRecordedChannels(audio(left,left));
  expect(checkMatchesMode(actualStereo,"stereo")).toBe(true);
  expect(checkMatchesMode(center,"stereo")).toBe(false);
  expect(checkMatchesMode(broken,"mono")).toBe(false);
  expect(checkMatchesMode(center,"mono")).toBe(true);
  expect(checkMatchesMode(center,"center-left")).toBe(true);
  expect(checkMatchesMode(broken,"center-left")).toBe(false);
  expect(checkMatchesMode(undefined,"mono")).toBe(false);
  expect(describeInputCheck(broken)).toContain("only on the left");
  expect(describeInputCheck(actualStereo)).toContain("not the number of physical microphones");
});
it("requests one channel by default, two for stereo/explicit channel selection, and preserves native stream",async()=>{
  expect(rehearsalAudioConstraints("").audio).toMatchObject({channelCount:{ideal:1}});
  expect(rehearsalAudioConstraints("mic","stereo").audio).toMatchObject({deviceId:{exact:"mic"},channelCount:{ideal:2}});
  expect(rehearsalAudioConstraints("mic","center-left").audio).toMatchObject({channelCount:{ideal:2}});
  const stop=vi.fn(),stream={getTracks:()=>[{stop}]} as unknown as MediaStream;
  for(const mode of ["mono","stereo"] as const){
    const prepared=await prepareRecordingInput(stream,mode);
    expect(prepared.stream).toBe(stream);
    prepared.close();expect(stop).not.toHaveBeenCalled();
  }
});
