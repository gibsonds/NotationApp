export const WAVEFORM_MAX_SECONDS = 12 * 60;
export const WAVEFORM_MAX_BYTES = 24 * 1024 * 1024;

export function supportsWaveformDecode(duration: number, bytes: number) {
  return Number.isFinite(duration) && duration > 0 && duration <= WAVEFORM_MAX_SECONDS
    && Number.isFinite(bytes) && bytes > 0 && bytes <= WAVEFORM_MAX_BYTES;
}

export function waveformPeaks(channels: readonly Float32Array[], bins = 144): number[] {
  const samples = channels[0]?.length ?? 0;
  if (!samples) return [];
  const peaks: number[] = [];
  for (let i = 0; i < bins; i++) {
    const first = Math.floor(i * samples / bins);
    const end = Math.min(samples, Math.max(first + 1, Math.floor((i + 1) * samples / bins)));
    let peak = 0;
    for (const channel of channels) {
      for (let j = first; j < end && j < channel.length; j++) {
        const amplitude = Math.abs(channel[j]);
        if (Number.isFinite(amplitude) && amplitude > peak) peak = amplitude;
      }
    }
    peaks.push(Math.min(1, peak));
  }
  return peaks;
}

/** Resample bounded recording-time peaks for a seek window. Unknown buckets are not silence. */
export function sampledPeakWindow(
  evidence: { bucketMs: number; peaks: readonly (number | null)[] },
  start: number, end: number, bins = 144,
): (number|null)[] {
  const {bucketMs,peaks}=evidence;
  if (!Number.isFinite(bucketMs) || bucketMs <= 0 || !Number.isFinite(start) ||
      start < 0 || !Number.isFinite(end) || end <= start || !Number.isInteger(bins) || bins<1 || bins>256 ||
      !Array.isArray(peaks) || peaks.length>3600) return [];
  const startMs = start*1000, windowMs=(end-start)*1000;
  const count=Math.min(bins,Math.max(1,Math.ceil(windowMs/bucketMs)));
  return Array.from({length:count},(_,i)=>{
    const lo=Math.floor((startMs+windowMs*i/count)/bucketMs);
    const hi=Math.min(peaks.length,Math.ceil((startMs+windowMs*(i+1)/count)/bucketMs));
    let max:number|null=null;
    for(let j=lo;j<hi;j++){
      const amp=peaks[j];
      if(typeof amp==="number" && Number.isFinite(amp) && amp>=0 && amp<=1)max=Math.max(max??0,amp);
    }
    return max;
  });
}
