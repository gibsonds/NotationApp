"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { rehearsalChartOwner, readRehearsalChartNotes, saveRehearsalChartNote, type RehearsalChartDestination } from "@/lib/rehearsal-chart-jump";
import { reviewTime } from "@/lib/rehearsal-review";

type NotesUI = { sections: ReadonlyMap<string,number>; show: (id:string) => void };
const NotesContext=createContext<NotesUI|null>(null);
export function usePerformRehearsalNotesLayout() {
  const ui=useContext(NotesContext);
  return ui ? JSON.stringify([...ui.sections]) : "";
}
const control="min-h-11 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";

export function PerformSectionRehearsalNotes({sectionId, measureOnly=false}: {sectionId:string; measureOnly?:boolean}) {
  const ui=useContext(NotesContext);
  const count=ui?.sections.get(sectionId);
  if (!count) return null;
  const classes="inline-flex min-h-11 items-center rounded-md px-2 text-xs font-medium not-italic text-purple-200";
  return measureOnly ? <span className={classes}>{count} private {count===1?"note":"notes"}</span>
    : <button type="button" onClick={()=>ui?.show(sectionId)} className={classes+" hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-blue-500"}>
      {count} private {count===1?"note":"notes"}
    </button>;
}

export default function PerformRehearsalNotes({
  children, chartId, title, bookId, sections, hidden, destination,
}: {children:ReactNode; chartId:string; title:string; bookId?:string; sections:ReadonlyMap<string,string>;
  hidden:boolean; destination?:RehearsalChartDestination}) {
  const [viewer,setViewer]=useState<string|null|undefined>(undefined);
  const [draftOpen,setDraftOpen]=useState(!!destination?.addAnnotation);
  const [text,setText]=useState("");
  const [error,setError]=useState("");
  const [savedVersion,invalidateNotes]=useState(0);
  const owner = rehearsalChartOwner(bookId);
  const notes = useMemo(()=>{
    void savedVersion;
    return owner ? readRehearsalChartNotes(chartId,bookId) : [];
  },[owner,chartId,bookId,savedVersion]);
  const dialog=useRef<HTMLDialogElement>(null);
  const textarea=useRef<HTMLTextAreaElement>(null);
  const draft=!!owner && !!destination && draftOpen && destination.chartId===chartId && destination.owner===owner;
  const showDialog=!!owner && (draft || viewer!==undefined);
  useEffect(()=>{
    if (!showDialog || !dialog.current) return;
    const popup=dialog.current;
    popup.showModal();
    if(draft) textarea.current?.focus({preventScroll:true});
    return ()=>{ if(popup.open) popup.close(); };
  },[draft,showDialog]);

  const close=()=>{setViewer(undefined);setDraftOpen(false);setText("");setError("");};
  const counts=new Map<string,number>();
  if(!hidden) for(const n of notes) if(n.sectionId) counts.set(n.sectionId,(counts.get(n.sectionId)??0)+1);
  return <NotesContext.Provider value={{sections:counts,show:setViewer}}>
    {children}
    {!hidden&&notes.length>0&&<button type="button" onClick={()=>setViewer(null)}
      className={control+" print-hide absolute bottom-16 right-3 z-20 bg-gray-900/90 text-purple-200 border border-purple-300/30"}>
      Rehearsal notes
    </button>}
    {showDialog&&<dialog ref={dialog} aria-label={draft?"Add private chart note":"Private rehearsal notes"}
      className="print-hide fixed inset-0 m-auto w-[440px] max-w-[92vw] max-h-[82dvh] overflow-auto rounded-xl border border-gray-200 bg-white p-5 text-gray-900 shadow-2xl backdrop:bg-black/40"
      onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}
      onKeyDown={e=>{ if (e.key==="Escape") e.stopPropagation(); }}
      onClick={e=>{if(e.target===e.currentTarget)close();}}>
      <div className="space-y-3">
        <h2 className="font-semibold">{draft?"Add private chart note":"Private rehearsal notes"}</h2>
        {draft && destination ? <form className="space-y-3" onSubmit={e=>{
          e.preventDefault();
          if(!text.trim())return;
          if(!saveRehearsalChartNote(destination,text)) {setError("Couldn’t save this note. Check your sign-in and device storage.");return;}
          invalidateNotes(v=>v+1);
          close();
        }}>
          <p className="text-sm text-gray-700">{title}{destination.sectionId?" · "+sections.get(destination.sectionId):" · Whole chart"} · Take {reviewTime(destination.elapsedMs)}</p>
          <label className="block text-sm">Note at this point in the recording
            <textarea ref={textarea} value={text} onChange={e=>setText(e.target.value)} maxLength={500} rows={3}
              className="mt-1 w-full rounded-lg border border-gray-300 p-2 text-base focus-visible:ring-2 focus-visible:ring-blue-500" />
          </label>
          <p className="text-xs text-gray-600">On this device only. No audio, link or note is shared with the songbook.</p>
          {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={close} className={control}>Cancel</button>
            <button disabled={!text.trim()} type="submit" className={control+" bg-blue-600 text-white disabled:opacity-40"}>Save note</button>
          </div>
        </form> : <>
          <ul className="grid gap-2">
            {notes.filter(n=>!viewer||n.sectionId===viewer).map(n=><li key={n.id} className="rounded-lg border border-gray-200 p-2">
              <p className="text-xs text-gray-600">{n.sectionId?sections.get(n.sectionId)??"Former section":"Whole chart"} · Take {reviewTime(n.atMs)}</p>
              <p className="whitespace-pre-wrap break-words text-sm">{n.text}</p>
            </li>)}
          </ul>
          <button type="button" onClick={close} className={control+" bg-gray-100"}>Close</button>
        </>}
      </div>
    </dialog>}
  </NotesContext.Provider>;
}
