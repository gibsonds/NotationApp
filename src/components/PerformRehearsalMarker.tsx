"use client";

import { useEffect, useRef, useState } from "react";

export default function PerformRehearsalMarker({ onMark }: { onMark: () => Promise<boolean> }) {
  const [feedback, setFeedback] = useState("");
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);
  useEffect(() => () => {
    latest.current++;
    if (reset.current !== null) clearTimeout(reset.current);
  }, []);

  return (
    <div className="absolute bottom-[max(7rem,env(safe-area-inset-bottom))] right-[max(0.5rem,env(safe-area-inset-right))] z-30">
      <button
        type="button" aria-label="Mark this spot" title="Mark this spot"
        className="flex min-h-11 items-center gap-1 rounded-lg border border-amber-300/50 bg-gray-900/95 px-2.5 text-sm font-medium text-amber-200 shadow-lg focus-visible:outline-2 focus-visible:outline-amber-300"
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
        Mark this spot
      </button>
      <span role="status" className={feedback ? "pointer-events-none absolute right-0 top-full mt-1 whitespace-nowrap rounded bg-gray-900 px-2 py-1 text-xs text-white" : "sr-only"}>
        {feedback}
      </span>
    </div>
  );
}
