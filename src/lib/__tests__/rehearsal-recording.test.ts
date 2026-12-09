import {describe,expect,it} from "vitest";
import {chooseRecordingMime, elapsedLabel, recordingExtension} from "../rehearsal-recording";

describe("rehearsal recording helpers",()=>{
  it("prefers compact AAC on Safari and falls back to Opus",()=>{
    expect(chooseRecordingMime(m=>m.startsWith("audio/mp4"))).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(chooseRecordingMime(m=>m==="audio/webm;codecs=opus")).toBe("audio/webm;codecs=opus");
    expect(chooseRecordingMime(()=>false)).toBeUndefined();
  });
  it("labels long sessions and correct file types",()=>{
    expect(elapsedLabel(7384000)).toBe("02:03:04");
    expect(recordingExtension("audio/mp4")).toBe("m4a");
    expect(recordingExtension("audio/webm;codecs=opus")).toBe("webm");
  });
});
