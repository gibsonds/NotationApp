"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CHARTS_PATH, WRITER_STORAGE, WRITER_HANDOFF, chartFile, draftTitle,
  draftToScore, lineKind, newDraft, readDraftBook, type Draft, type DraftBook } from "@/lib/songwriting-drafts";

function download(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const button = "min-h-11 px-3 rounded-lg text-sm font-medium text-slate-300 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-blue-400";

export default function WriterPage() {
  const [book, setBook] = useState<DraftBook | null>(null);
  const bookRef = useRef<DraftBook | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [preview, setPreview] = useState(false);
  const [showDrafts, setShowDrafts] = useState(false);
  const [handoffError, setHandoffError] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);

  const persist = useCallback((next: DraftBook) => {
    bookRef.current = next;
    setBook(next);
    try {
      // An unreadable book must not be silently overwritten.
      if (storageBlocked) throw new Error("Saved drafts unavailable");
      localStorage.setItem(WRITER_STORAGE, JSON.stringify(next));
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }, [storageBlocked]);

  useEffect(() => {
    try {
      const next = readDraftBook(localStorage);
      localStorage.setItem(WRITER_STORAGE, JSON.stringify(next));
      bookRef.current = next;
      setBook(next);
    } catch {
      const draft = newDraft();
      const next = { activeId: draft.id, drafts: [draft] };
      bookRef.current = next;
      setBook(next);
      setStorageBlocked(true);
      setSaveError(true);
    }
  }, []);

  // Merge edits to this draft with other draft IDs saved by another tab.
  // Concurrent writers on the same draft retain last edit; source text is never
  // automatically copied to an account or songbook.
  const saveDraft = useCallback((draft: Draft) => {
    const previous = bookRef.current;
    if (!previous) return;
    let drafts = previous.drafts;
    try {
      const latest = readDraftBook(localStorage).drafts;
      const merged = new Map(drafts.map(d => [d.id, d]));
      latest.forEach(d => {
        if (!merged.has(d.id) || merged.get(d.id)!.updatedAt < d.updatedAt) merged.set(d.id, d);
      });
      drafts = [...merged.values()];
    } catch { /* persist reports unavailable storage */ }
    persist({ activeId: draft.id, drafts: [draft, ...drafts.filter(d => d.id !== draft.id)] });
  }, [persist]);

  const focusEditor = () => {
    editor.current?.focus();
    requestAnimationFrame(() => editor.current?.focus());
  };

  const startNew = useCallback(() => {
    setPreview(false);
    setShowDrafts(false);
    saveDraft(newDraft());
    editor.current?.focus();
    requestAnimationFrame(() => editor.current?.focus());
  }, [saveDraft]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        startNew();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startNew]);

  const draft = book?.drafts.find(d => d.id === book.activeId);
  const canExport = !!draft?.text.trim();
  const openCharts = () => {
    if (!draft) return;
    try {
      // Never put unpublished lyrics in a URL or automatically overwrite a chart.
      sessionStorage.setItem(WRITER_HANDOFF, JSON.stringify(draftToScore(draft)));
      window.location.assign(CHARTS_PATH);
    } catch {
      setHandoffError(true);
    }
  };
  const exportFile = () => {
    if (draft) download(chartFile(draft), `${draftTitle(draft).replace(/[\\/:*?"<>|]/g, "_")}.notation`, "application/json");
  };

  return (
    <main className="bg-[#111322] text-slate-100 min-h-dvh flex flex-col font-sans">
      <header className="sticky top-0 z-10 bg-[#111322]/95 border-b border-white/10 px-3 sm:px-6 py-2">
        <div className="max-w-[900px] mx-auto flex flex-wrap items-center gap-1">
          <a href={CHARTS_PATH} className={button + " flex items-center"}>‹ Charts</a>
          <span className="hidden sm:inline text-base font-semibold mr-auto">Songwriter</span>
          <button type="button" className={button} onClick={() => setShowDrafts(v => !v)} aria-expanded={showDrafts}>Drafts{book ? ` (${book.drafts.length})` : ""}</button>
          <button type="button" className={button} onClick={() => {
            setShowDrafts(false);
            setPreview(v => !v);
            if (preview) focusEditor();
          }} aria-pressed={preview}>{preview ? "Write" : "Preview"}</button>
          <button type="button" title="New draft (⌘N / Ctrl+N)" onClick={startNew}
            className="ml-auto bg-blue-600 hover:bg-blue-500 min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-300">+ New</button>
        </div>
      </header>
      <div className="w-full max-w-[900px] px-4 sm:px-8 py-5 mx-auto flex-1 flex flex-col">
        <div className="flex items-center justify-between text-xs mb-4 text-slate-400">
          <span className="font-medium uppercase tracking-widest">Song draft</span>
          <span role="status" className={saveError ? "text-amber-300" : "text-slate-400"}>{saveError ? "Not saved · download a copy" : book ? "Saved on this device" : "Loading..."}</span>
        </div>
        {saveError && <p className="text-sm text-amber-300 mb-3">Browser storage is unavailable. Keep this tab open and download your text before leaving.</p>}
        {showDrafts && <nav aria-label="Saved drafts" className="border border-white/10 rounded-xl mb-4 overflow-hidden">
          {book?.drafts.map(d => <button type="button" key={d.id} className={"w-full min-h-12 flex items-center justify-between px-4 text-left hover:bg-white/10 " + (d.id === book.activeId ? "bg-white/5" : "")}
            onClick={() => { saveDraft(d); setShowDrafts(false); setPreview(false); focusEditor(); }}>
            <span className="truncate">{draftTitle(d)}</span><span className="text-xs text-slate-400 ml-3 shrink-0">{new Date(d.updatedAt).toLocaleDateString()}</span>
          </button>)}
        </nav>}
        {draft && (preview ?
          <div aria-label="Chord-aware preview" className="font-mono whitespace-pre flex-1 overflow-x-auto text-[17px] leading-8 min-h-[45vh]">
            {draft.text.split("\n").map((line, i) => <div key={i} className={
              lineKind(line) === "chords" ? "text-amber-300 font-medium" : lineKind(line) === "section" ? "text-pink-300 font-semibold" : ""
            }>{line || "\u00a0"}</div>)}
          </div> :
          <textarea key={draft.id} ref={editor} autoFocus aria-label="Song draft" value={draft.text}
            onChange={e => saveDraft({ ...draft, text: e.currentTarget.value, updatedAt: Date.now() })}
            wrap="off" spellCheck={false} placeholder={"Start typing…\n\nC     G     Am     F\nYour lyrics go here."}
            className="flex-1 w-full resize-none bg-transparent focus:outline-none min-h-[52vh] font-mono text-[17px] leading-8 placeholder:text-slate-600 whitespace-pre overflow-x-auto" />)}
        <footer className="border-t border-white/10 mt-5 pt-3 pb-[env(safe-area-inset-bottom)]">
          <details className="text-sm text-slate-400">
            <summary className="cursor-pointer min-h-11 flex items-center">More · export and open in Charts</summary>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!canExport || saveError} onClick={openCharts} className={button + " border border-slate-700 disabled:opacity-40"}>Open in Charts…</button>
              <button type="button" disabled={!canExport} onClick={exportFile} className={button + " disabled:opacity-40"}>Download chart</button>
              <button type="button" disabled={!canExport} onClick={() => draft && download(draft.text, "song-draft.txt", "text/plain")} className={button + " disabled:opacity-40"}>Download text</button>
            </div>
            <p className="text-xs mt-2">Drafts stay in this browser. Open in Charts prepares a new chart; no songbook is changed until you save it there.</p>
            {handoffError && <p role="alert" className="text-amber-300">Could not open Charts. Download the chart instead and use File → Open Project.</p>}
          </details>
        </footer>
      </div>
    </main>
  );
}
