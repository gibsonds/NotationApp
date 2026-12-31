import {afterEach,expect,it,vi} from "vitest";
import {MAX_MEASURED_WAVEFORM_BYTES,measureListeningCopyWaveform} from "../listening-copy-waveform";

afterEach(()=>vi.unstubAllGlobals());
it("refuses unknown size/time or excessive file size before allocating decoded audio",async()=>{
  const decode=vi.fn();
  vi.stubGlobal("OfflineAudioContext",class {decodeAudioData=decode;});
  await expect(measureListeningCopyWaveform(new Blob(["x"]),0)).rejects.toThrow();
  await expect(measureListeningCopyWaveform(new Blob(["x"]),86_400_001)).rejects.toThrow();
  await expect(measureListeningCopyWaveform({size:MAX_MEASURED_WAVEFORM_BYTES+1} as Blob,5000)).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
});
it("rejects non-MP4, oversized metadata and malformed boxes without unbounded decode",async()=>{
  const decode=vi.fn();
  vi.stubGlobal("OfflineAudioContext",class {decodeAudioData=decode;});
  const invalid=new Blob([new Uint8Array([0,0,0,20,109,111,111,118,0,0,0,0])]);
  await expect(measureListeningCopyWaveform(invalid,65000)).rejects.toThrow();
  const huge=new Blob([new Uint8Array([0,128,0,9,109,111,111,118]),new Uint8Array(8*1024*1024+1)]);
  await expect(measureListeningCopyWaveform(huge,65000)).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
});
it("measures the actual short output across channels, including quiet bins",async()=>{
  const n=8000;
  const right=new Float32Array(n);right.fill(.5,4000,6000);right[7999]=.8;
  const left=new Float32Array(n);left[1000]=.25;
  vi.stubGlobal("OfflineAudioContext",class{
    async decodeAudioData(){return {numberOfChannels:2,sampleRate:8000,duration:1,getChannelData:(c:number)=>c===0?left:right};}
  });
  const wave=await measureListeningCopyWaveform(new Blob(["fixture"]),1000);
  expect(wave.peaks.length).toBe(500);
  expect(wave.peaks[62]).toBe(64);
  expect(wave.peaks[250]).toBe(128);
  expect(wave.peaks.at(-1)).toBe(204);
  expect(wave.peaks[10]).toBe(0);
});
it("cancels a stalled decoder without publishing a partial waveform",async()=>{
  const controller=new AbortController();
  const decode=vi.fn(()=>new Promise(()=>{}));
  vi.stubGlobal("OfflineAudioContext",class{decodeAudioData=decode;});
  const task=measureListeningCopyWaveform(new Blob(["fixture"]),1000,undefined,controller.signal);
  const eventual=expect(task).rejects.toThrow("canceled");
  await vi.waitFor(()=>expect(decode).toHaveBeenCalledTimes(1));
  controller.abort();
  await eventual;
});
