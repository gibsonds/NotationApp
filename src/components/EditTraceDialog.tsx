"use client";
import { useEffect, useRef, useState } from "react";
import {
  clearEditTrace, formatEditTrace, getEditTraceStatus, startEditTrace, stopEditTrace,
} from "@/lib/edit-trace";

export default function EditTraceDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState(getEditTraceStatus);
  const [result, setResult] = useState("");
  const refresh = () => { setStatus(getEditTraceStatus()); setResult(""); };
  useEffect(() => { dialog.current?.showModal(); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatEditTrace());
      setResult("Report copied. Paste it into your chat when you’re ready to share it.");
    } catch {
      setResult("Couldn’t copy. Select the report below and copy it manually.");
    }
  };
  return (
    <dialog ref={dialog} onCancel={onClose} aria-labelledby="edit-trace-heading"
      className="w-[440px] max-w-[92vw] rounded-xl bg-[#1a1a2e] text-white p-5 m-auto backdrop:bg-black/50">
      <header className="flex items-center justify-between gap-3">
        <h2 id="edit-trace-heading" className="text-base font-semibold">Editing diagnostics</h2>
        <button type="button" onClick={onClose} className="min-h-11 px-2 text-gray-300" aria-label="Close editing diagnostics">Close</button>
      </header>
      <p className="my-3 text-sm text-gray-300">Records editing clicks, navigation keys and save outcomes in this tab. No song titles, lyrics, chord text or typing. Nothing is sent automatically. Refreshing the tab clears the report.</p>
      <p className="text-sm text-gray-300" role="status">
        {status.recording ? "Recording. Close this window to keep editing." : `${status.count} events captured.`}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {status.recording ? (
          <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4" onClick={() => { stopEditTrace(); refresh(); }}>Stop recording</button>
        ) : !status.count ? (
          <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4" onClick={() => { startEditTrace(); onClose(); }}>Start recording</button>
        ) : (
          <>
            <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4" onClick={() => void copy()}>Copy editing report</button>
            <button type="button" className="min-h-11 px-3 text-gray-300" onClick={() => { clearEditTrace(); refresh(); }}>Clear</button>
          </>
        )}
      </div>
      {result && <p className="mt-2 text-sm" role="status">{result}</p>}
      {result.startsWith("Couldn’t") && (
        <textarea className="mt-2 w-full text-black" aria-label="Editing report" readOnly value={formatEditTrace()} />
      )}
    </dialog>
  );
}
