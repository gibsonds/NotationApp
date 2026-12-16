import { sampledPeakWindow } from "../rehearsal-waveform";
import { describe, expect, it } from "vitest";
import { supportsWaveformDecode, waveformPeaks, WAVEFORM_MAX_BYTES, WAVEFORM_MAX_SECONDS } from "../rehearsal-waveform";

describe("rehearsal waveform", () => {
  it("retains peaks across channels and at the last sample", () => {
    expect(waveformPeaks([
      new Float32Array([0, -0.5, 0, 0, 0, 0, 0, 0.75]),
      new Float32Array([0, 0, 0, -1, 0.25, 0, 0, 0]),
    ], 4)).toEqual([0.5, 1, 0.25, 0.75]);
  });
  it("handles silence, one sample, non-finite values and clipping", () => {
    expect(waveformPeaks([], 3)).toEqual([]);
    expect(waveformPeaks([new Float32Array([0.5])], 3)).toEqual([0.5, 0.5, 0.5]);
    expect(waveformPeaks([new Float32Array([NaN, 0, 1.25, Infinity])], 2)).toEqual([0, 1]);
  });
  it("requires known and bounded size and duration before decoding", () => {
    expect(supportsWaveformDecode(WAVEFORM_MAX_SECONDS, WAVEFORM_MAX_BYTES)).toBe(true);
    expect(supportsWaveformDecode(WAVEFORM_MAX_SECONDS + 1, 10)).toBe(false);
    expect(supportsWaveformDecode(10, WAVEFORM_MAX_BYTES + 1)).toBe(false);
    expect(supportsWaveformDecode(Infinity, 10)).toBe(false);
    expect(supportsWaveformDecode(0, 10)).toBe(false);
    expect(supportsWaveformDecode(10, 0)).toBe(false);
  });
});

it("scrubs captured peaks at absolute time without turning missing data into silence",()=>{
  const evidence={bucketMs:1000,peaks:[.1,.8,null,.3,.7]};
  expect(sampledPeakWindow(evidence,1,4)).toEqual([.8,null,.3]);
  expect(sampledPeakWindow(evidence,1,5,2)).toEqual([.8,.7]);
  expect(sampledPeakWindow(evidence,720,721)).toEqual([null]);
  expect(sampledPeakWindow({bucketMs:0,peaks:[1]},0,1)).toEqual([]);
});
