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
