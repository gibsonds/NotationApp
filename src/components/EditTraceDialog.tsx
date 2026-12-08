"use client";
import { useEffect, useRef, useState } from "react";
import {
  formatEditTrace, getEditTraceStatus,
} from "@/lib/edit-trace";
import { clearLocalEditDiagnostics, didUploadEditDiagnostics, editDiagnosticsAllowed, readOwnEditDiagnostics, setEditDiagnosticsAllowed } from "@/lib/edit-diagnostics-cloud";

export default function EditTraceDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState(getEditTraceStatus);
  const [result, setResult] = useState("");
  const [cloudReport, setCloudReport] = useState("");
  const [allowed, setAllowed] = useState(editDiagnosticsAllowed);
  const refresh = () => { setAllowed(editDiagnosticsAllowed()); setStatus(getEditTraceStatus()); setResult(""); };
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
      <p className="my-3 text-sm text-gray-300">When you’re signed in, Charts automatically uploads counts of editing clicks, navigation and saves to your account. Detailed events stay in this tab. No song titles, lyrics, chord text or typed characters. Cloud reports expire after 14 days. You can turn this off for this browser.</p>
      <p className="text-sm text-gray-300" role="status">
        {status.recording ? (didUploadEditDiagnostics() ? "Recording. Upload confirmed." : "Recording. Aggregates upload about every two minutes.") : "Not recording."}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4" onClick={() => {
          setEditDiagnosticsAllowed(!allowed);
          refresh();
        }}>{allowed ? "Turn off diagnostics" : "Turn on diagnostics"}</button>
        <button type="button" className="min-h-11 px-3 text-gray-300" onClick={() =>
          void readOwnEditDiagnostics().then(batches => {
            setCloudReport(batches.length ? JSON.stringify(batches, null, 2) : "No uploaded reports yet.");
          }, (error: Error) => setCloudReport(error.message))
        }>View uploaded reports</button>
        {status.count > 0 && (
          <>
            <button type="button" className="min-h-11 px-3 text-gray-300" onClick={() => void copy()}>Copy local trace</button>
            <button type="button" className="min-h-11 px-3 text-gray-300" onClick={() => {
              clearLocalEditDiagnostics(); refresh();
            }}>Clear local trace</button>
          </>
        )}
      </div>
      {cloudReport && <pre className="mt-2 max-h-48 overflow-auto text-xs">{cloudReport}</pre>}
      {result && <p className="mt-2 text-sm" role="status">{result}</p>}
      {result.startsWith("Couldn’t") && (
        <textarea className="mt-2 w-full text-black" aria-label="Editing report" readOnly value={formatEditTrace()} />
      )}
    </dialog>
  );
}
