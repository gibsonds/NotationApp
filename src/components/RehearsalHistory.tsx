"use client";

import { useEffect, useState } from "react";
import { findRehearsalHistory, type RehearsalSong } from "@/lib/rehearsal-history";
import type { RehearsalSession } from "@/lib/rehearsal-recording";
import { reviewTime } from "@/lib/rehearsal-review";

type Props = {
  session: RehearsalSession;
  song: RehearsalSong;
  onOpen: (session: RehearsalSession, atMs: number) => void;
  collapsible?: boolean;
};
type Result = Awaited<ReturnType<typeof findRehearsalHistory>>;

const button = "min-h-11 rounded-md px-2 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500";

const dateFormat = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function TakeList({ session, song, onOpen }: Props) {
  const [result, setResult] = useState<Result | "error" | null>(null);
  const { owner, id } = session;
  const { chartId, bookId } = song;

  useEffect(() => {
    const ctrl = new AbortController();
    void findRehearsalHistory({ owner, id }, { chartId, bookId }, ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) setResult(data);
    }).catch(() => {
      if (!ctrl.signal.aborted) setResult("error");
    });
    return () => ctrl.abort();
  }, [owner, id, chartId, bookId]);

  if (!chartId) return <p className="text-sm text-gray-600">No chart ID was saved for this part of the take. Open the chart during future rehearsals to build its history.</p>;
  if (result === "error") return <p role="status" className="text-sm text-gray-600">Couldn’t read rehearsal history from this device.</p>;
  if (!result) return <p role="status" className="text-sm text-gray-600">Looking for other takes on this device…</p>;
  return <div className="space-y-2">
    {!result.entries.length
      ? <p className="text-sm text-gray-600">No other takes for this chart on this device. Open it while recording another rehearsal to see that take here.</p>
      : <>
        <p className="text-xs text-gray-600">Saved takes on this device, matched to this exact chart. Times show when it was open.</p>
        <ul className="divide-y">
          {result.entries.map(({ session: take, spans }) => <li key={take.id} className="py-2">
            <p className="text-sm font-medium">{dateFormat(take.startedAt)}</p>
            <div className="flex flex-wrap gap-x-2">
              {spans.map(span => <button key={span.startMs} type="button" className={button}
                aria-label={`Open ${dateFormat(take.startedAt)} rehearsal at ${reviewTime(span.startMs)}`}
                onClick={() => onOpen(take, span.startMs)}>
                {reviewTime(span.startMs)}–{reviewTime(span.endMs)}
              </button>)}
            </div>
          </li>)}
        </ul>
      </>}
    {result.skipped > 0 && <p className="text-xs text-gray-600">Some older take logs couldn’t be read.</p>}
  </div>;
}

/** Opens related reports for the exact same chart, never by song title. */
export default function RehearsalHistory(props: Props) {
  const [open, setOpen] = useState(false);
  const stableKey = JSON.stringify([props.session.owner, props.session.id, props.song.bookId, props.song.chartId]);
  if (props.collapsible) return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className={`flex w-fit cursor-pointer items-center ${button}`}>Rehearsal history</summary>
    {open && <TakeList key={stableKey} {...props}/>}
  </details>;
  return <section aria-label={`Rehearsal history: ${props.song.title}`}>
    <h3 className="mb-2 font-medium">Rehearsal history</h3>
    <TakeList key={stableKey} {...props}/>
  </section>;
}
