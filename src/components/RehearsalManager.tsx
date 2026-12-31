"use client";

import {useEffect,useRef,type ReactNode} from "react";

const control="min-h-11 rounded-lg px-4 text-sm font-medium focus-visible:ring-2 focus-visible:ring-blue-500";
export default function RehearsalManager({children,onClose,onRecord}:{children:ReactNode;onClose:()=>void;onRecord:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null),title=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    const d=dialog.current;
    if(d&&!d.open)d.showModal();
    title.current?.focus();
    return()=>{if(d?.open)d.close();};
  },[]);
  return <dialog aria-labelledby="rehearsal-manager-title" ref={dialog} onCancel={e=>{e.preventDefault();onClose();}}
    className="print-hide fixed inset-0 m-0 h-[100dvh] max-h-none w-screen max-w-none overflow-y-auto bg-slate-50 text-slate-950">
    <header className="sticky top-0 z-10 border-b border-slate-200 bg-white pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Charts · Recording library</p>
          <h1 id="rehearsal-manager-title" tabIndex={-1} ref={title} className="text-2xl font-semibold tracking-tight">Rehearsals</h1>
          <p className="text-sm text-slate-600">Review, back up and save your recordings.</p></div>
        <div className="flex flex-wrap gap-1">
          <button className={control+" text-rose-700 hover:bg-rose-50"} onClick={onRecord}>Record rehearsal</button>
          <button className={control+" text-blue-700 hover:bg-blue-50"} onClick={onClose}>Close (Esc)</button>
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-4xl space-y-4 px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">{children}</main>
  </dialog>;
}
