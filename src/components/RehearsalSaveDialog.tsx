"use client";

import {useEffect,useRef,type ReactNode} from "react";

/** A second, explicit save step. iOS Web Share requires a fresh user gesture
 * after any asynchronous archive preparation. Return to the same manager row. */
export default function RehearsalSaveDialog({children,onClose}:{children:ReactNode;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const d=dialog.current;if(d&&!d.open)d.showModal();
    return()=>{if(d?.open)d.close();};
  },[]);
  return <dialog ref={dialog} aria-labelledby="rehearsal-save-title" onCancel={e=>{e.preventDefault();onClose();}}
    className="print-hide m-auto max-h-[90dvh] w-[560px] max-w-[92vw] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 text-slate-950 shadow-2xl backdrop:bg-black/40">
    <div className="flex items-center justify-between gap-2">
      <h2 id="rehearsal-save-title" className="text-lg font-semibold">Save rehearsal file</h2>
      <button className="min-h-11 rounded-lg px-3 text-sm text-gray-700 focus-visible:ring-2 focus-visible:ring-blue-500" onClick={onClose}>Back (Esc)</button>
    </div>
    <div className="mt-2 space-y-3">{children}</div>
  </dialog>;
}
