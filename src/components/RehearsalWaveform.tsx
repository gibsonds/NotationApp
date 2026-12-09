"use client";

import { useEffect, useState } from "react";
import { supportsWaveformDecode, waveformPeaks } from "@/lib/rehearsal-waveform";

interface Props {
  audio: Blob | null;
  duration: number;
  time: number;
  onSeek: (seconds: number) => void;
}

// Cache only the small peak array, not decoded audio. The blob can be collected
// on close, and React remounts don't launch a second decode for the same file.
const cache = new WeakMap<Blob, Promise<number[]>>();
function getPeaks(blob: Blob): Promise<number[]> {
  const cached = cache.get(blob);
  if (cached) return cached;
  const result = (async () => {
    if (typeof OfflineAudioContext === "undefined") return [];
    const context = new OfflineAudioContext(1, 1, 8000);
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    return waveformPeaks(Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index)));
  })().catch(() => []);
  cache.set(blob, result);
  return result;
}

function timestamp(seconds: number) {
  const value = Math.floor(seconds);
  const hours = Math.floor(value / 3600);
  const mins = Math.floor(value / 60) % 60;
  const sec = String(value % 60).padStart(2, "0");
  return hours ? `${hours}:${String(mins).padStart(2, "0")}:${sec}` : `${mins}:${sec}`;
}

export default function RehearsalWaveform({ audio, duration, time, onSeek }: Props) {
  const [result, setResult] = useState<{ blob: Blob; peaks: number[] } | null>(null);
  const decode = audio !== null && supportsWaveformDecode(duration, audio.size);
  useEffect(() => {
    if (!audio || !decode) return;
    let active = true;
    void getPeaks(audio).then(peaks => {
      if (active) setResult({ blob: audio, peaks });
    });
    return () => { active = false; };
  }, [audio, decode]);

  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const position = Number.isFinite(time) ? Math.min(length, Math.max(0, time)) : 0;
  const progress = length ? position / length : 0;
  const peaks = decode && result?.blob === audio ? result.peaks : null;
  return (
    <div className="min-w-0 space-y-1">
      <div className="relative isolate flex min-h-16 flex-col justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 px-3 focus-within:ring-2 focus-within:ring-blue-500">
        {peaks && peaks.length > 0 && (
          <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 h-full w-full px-3 opacity-80" viewBox={`0 0 ${peaks.length * 4} 50`} preserveAspectRatio="none">
            {peaks.map((peak, index) => {
              const height = Math.max(2, Math.sqrt(peak) * 39);
              return <rect key={index} x={index * 4 + 0.6} y={(50 - height) / 2} width={2.8} height={height} rx={1} className={index / peaks.length < progress ? "fill-blue-500" : "fill-slate-300"} />;
            })}
          </svg>
        )}
        <input
          aria-label="Seek in rehearsal recording"
          aria-valuetext={`${timestamp(position)} of ${timestamp(length)}`}
          className="relative z-10 min-h-11 w-full cursor-pointer accent-blue-600 focus:outline-none disabled:cursor-default"
          style={peaks?.length ? { opacity: 0.75 } : undefined}
          type="range"
          min={0}
          max={length || 1}
          step="any"
          value={position}
          disabled={!length}
          onChange={event => onSeek(Number(event.currentTarget.value))}
        />
      </div>
      <div className="flex justify-between gap-2 text-xs tabular-nums text-slate-600">
        <span>{timestamp(position)} / {timestamp(length)}</span>
        {audio && !decode && length > 0 && <span>Timeline only for longer takes</span>}
        {decode && !peaks && <span>Preparing waveform…</span>}
        {peaks?.length === 0 && <span>Waveform unavailable</span>}
      </div>
    </div>
  );
}
