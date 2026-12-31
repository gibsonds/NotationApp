"use client";

import type { RehearsalPerformControls } from "@/lib/rehearsal-recording";
import { useEffect, useRef, useState } from "react";

export default function PerformRehearsalMarker({ onMark,controls }: { onMark: () => Promise<boolean>;controls:RehearsalPerformControls }) {
  const [feedback, setFeedback] = useState("");
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);
  useEffect(() => () => {
    latest.current++;
    if (reset.current !== null) clearTimeout(reset.current);
  }, []);

  const secondary="min-h-11 rounded-lg border border-gray-500 bg-gray-900/95 px-2 text-sm text-white shadow-lg focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50";
  return (
    <div role="region" aria-label="Rehearsal quick controls" className="absolute bottom-[calc(11.5rem+env(safe-area-inset-bottom))] sm:bottom-[calc(7.5rem+env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] z-30 grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#0f0f1f] p-1 sm:flex sm:justify-end">
      {controls.phase==="saved"? <button className={secondary} type="button" onClick={controls.newTake}>Start another take</button> : <>
      <button
        type="button" disabled={controls.phase!=="recording"} aria-label="Mark this spot" title="Mark this spot"
        className="flex min-h-11 items-center justify-center gap-1 rounded-lg border border-amber-300/50 bg-gray-900/95 px-2.5 text-sm font-medium text-amber-200 shadow-lg focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50"
        onClick={async () => {
          const request = ++latest.current;
          if (reset.current !== null) clearTimeout(reset.current);
          setFeedback("");
          const saved = await onMark().catch(() => false);
          if (request !== latest.current) return;
          setFeedback(saved ? "Spot marked" : "Couldn’t save marker");
          reset.current = setTimeout(() => setFeedback(""), 2200);
        }}
      >
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M5 21V4m0 1h13l-3 4 3 4H5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {feedback ? <span role="status">{feedback}</span> : "Mark this spot"}
      </button>
      <button type="button" className={secondary+(controls.outsideChart?" border-amber-300 text-amber-200":"")} aria-pressed={controls.outsideChart}
        disabled={controls.phase!=="recording"} onClick={controls.toggleOutsideChart}>{controls.outsideChart?"Back in Charts":"Using outside chart"}</button>
      <div aria-label="Rehearsal recording controls" className="contents sm:flex sm:gap-1">
        <button type="button" className={secondary} disabled={controls.phase==="stopping"} onClick={controls.togglePause}>{controls.phase==="paused"?"Resume":"Pause"}</button>
        <button type="button" className={secondary+" text-red-200"} disabled={controls.phase==="stopping"} onClick={controls.stop}>{controls.phase==="stopping"?"Saving…":"Stop & save"}</button>
      </div></>}
    </div>
  );
}
