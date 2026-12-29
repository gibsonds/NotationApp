"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CHARTS_PATH, WRITER_STORAGE, WRITER_HANDOFF, chartFile, draftTitle,
  draftToScore, lineKind, newDraft, readDraftBook, type Draft, type DraftBook,
  DEFAULT_WRITER_PREFS, WRITER_PREFERENCES, readWriterPrefs, type WriterPrefs,
  parseAnchors, insertAnchor, detachAnchorLine, anchorIssues, songForm, writerKeyHint, validWriterChord, selectedFreeChord, moveFreeChord, type SelectedChord } from "@/lib/songwriting-drafts";

function download(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const button = "min-h-11 px-3 rounded-lg text-sm font-medium text-slate-300 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-blue-400";

/** The labels are positioned at the actual text insertion points, not at
 * a guessed word boundary. Close labels stack rather than shift the anchors. */
function PreviewLine({ line }: { line: string }) {
  const kind = lineKind(line);
  const { lyrics, anchors } = parseAnchors(line);
  if (kind === "section" || !anchors.length) return <div className={
    kind === "chords" ? "text-amber-300" : kind === "section" ? "text-pink-300 font-semibold" : ""
  }>{line || "\u00a0"}</div>;
  const ends: number[] = [];
  const positioned = anchors.map(anchor => {
    let lane = ends.findIndex(end => end < anchor.col);
    if (lane < 0) lane = ends.length;
    ends[lane] = anchor.col + anchor.chord.length;
    return { ...anchor, lane };
  });
  let col = 0;
  return <div aria-label="Anchored chord line" style={{ paddingTop: `${ends.length * 1.2}em` }}>
    {positioned.map((a, i) => {
      const segment = lyrics.slice(col, a.col);
      col = a.col;
      return <Fragment key={i}>{segment}<span className="relative">
        <span title="Anchored chord" className="absolute left-0 text-cyan-300 leading-tight border-b border-dotted border-cyan-500"
          style={{ bottom: `${1.15 + a.lane * 1.2}em` }}>{a.chord}</span>
      </span></Fragment>;
    })}
    {lyrics.slice(col) || "\u00a0"}
  </div>;
}

export default function WriterPage() {
  const [book, setBook] = useState<DraftBook | null>(null);
  const bookRef = useRef<DraftBook | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [preview, setPreview] = useState(false);
  const [showDrafts, setShowDrafts] = useState(false);
  const [handoffError, setHandoffError] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const selection = useRef(0);
  const selectionEnd = useRef(0);
  const [pendingAnchor, setPendingAnchor] = useState<{ draftId: string; text: string; source: SelectedChord } | null>(null);
  const [moveMessage, setMoveMessage] = useState("");
  const [appleKeys, setAppleKeys] = useState(true);
  const modLabel = appleKeys ? "⌘" : "Ctrl+";
  const anchorShortcut = appleKeys ? "⌘⇧Enter" : "Ctrl+Shift+Enter";
  const [prefs, setPrefs] = useState<WriterPrefs>(DEFAULT_WRITER_PREFS);
  const [showLayout, setShowLayout] = useState(false);
  const [showChord, setShowChord] = useState(false);
  const [chord, setChord] = useState("");
  const [chordMessage, setChordMessage] = useState("");
  useEffect(() => {
    setPrefs(readWriterPrefs(localStorage));
    setAppleKeys(/Mac|iPad|iPhone|iPod/i.test(navigator.platform + " " + navigator.userAgent));
  }, []);
  const changePref = (key: keyof WriterPrefs, value: number) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    try { localStorage.setItem(WRITER_PREFERENCES, JSON.stringify(next)); } catch { /* settings remain usable for this session */ }
  };
  const captureSelection = () => {
    if (editor.current) {
      selection.current = editor.current.selectionStart;
      selectionEnd.current = editor.current.selectionEnd;
    }
  };
  const cancelMove = () => { setPendingAnchor(null); setMoveMessage(""); };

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
    setShowChord(false);
    setPendingAnchor(null);
    setMoveMessage("");
    selection.current = 0;
    selectionEnd.current = 0;
    saveDraft(newDraft());
    editor.current?.focus();
    requestAnimationFrame(() => editor.current?.focus());
  }, [saveDraft]);

  const draft = book?.drafts.find(d => d.id === book.activeId);
  const content = draft?.text ?? "";
  const form = useMemo(() => songForm(content), [content]);
  const key = useMemo(() => writerKeyHint(content), [content]);
  const issues = useMemo(() => anchorIssues(content), [content]);
  const canExport = !!content.trim();
  const canChart = canExport && !issues.length;
  const updateAtCaret = (result: { text: string; caret: number } | null, error: string) => {
    if (!draft || !result) { setChordMessage(error); return; }
    saveDraft({ ...draft, text: result.text, updatedAt: Date.now() });
    setChordMessage("");
    setChord("");
    setShowChord(false);
    selection.current = result.caret;
    selectionEnd.current = result.caret;
    // The editor stays a native textarea for normal iOS selection, paste, Enter.
    // Restore the insertion point after React updates its value.
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(result.caret, result.caret);
    });
  };
  const anchorExisting = () => {
    if (!draft || preview) return;
    captureSelection();
    if (!pendingAnchor) {
      const source = selectedFreeChord(content, selection.current, selectionEnd.current);
      if (!source) {
        setMoveMessage("Select or tap inside one chord on its own chord row, then Anchor chord.");
        return;
      }
      setPendingAnchor({ draftId: draft.id, text: content, source });
      setMoveMessage("");
      setShowChord(false);
      // Preserve the source visibly in the status panel even after native
      // selection disappears when the user taps the target lyric.
      editor.current?.focus();
      editor.current?.setSelectionRange(source.start, source.end);
      return;
    }
    // If the text or draft changed since selecting the source, reject stale
    // offsets. No chord was removed while the move was pending.
    if (pendingAnchor.draftId !== draft.id || pendingAnchor.text !== content) {
      setPendingAnchor(null);
      setMoveMessage("Draft changed. Select the chord again.");
      return;
    }
    const result = moveFreeChord(content, pendingAnchor.source, selection.current);
    if (!result) {
      setMoveMessage("Tap the exact syllable or word in a lyric line, then Anchor here. Your original chord is still in place.");
      return;
    }
    updateAtCaret(result, "");
    setPendingAnchor(null);
    setMoveMessage(`Anchored ${pendingAnchor.source.chord}.`);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        startNew();
      } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key === "Enter" && !preview &&
          !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        anchorExisting();
      } else if (event.key === "Escape" && pendingAnchor) {
        event.preventDefault();
        cancelMove();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const anchorChord = () => updateAtCaret(insertAnchor(content, selection.current, chord.trim()),
    "Place the cursor in a lyric line, outside an existing chord marker.");
  const detachChord = () => updateAtCaret(detachAnchorLine(content, selection.current),
    "Place the cursor on a line with anchored chords. If chord labels overlap, separate them first.");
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
            setShowChord(false);
            cancelMove();
            setPreview(v => !v);
            if (preview) focusEditor();
          }} aria-pressed={preview}>{preview ? "Write" : "Preview"}</button>
          <button type="button" title="New draft; use the button if the browser captures the shortcut" aria-keyshortcuts={appleKeys ? "Meta+N" : "Control+N"} onClick={startNew}
            className="ml-auto bg-blue-600 hover:bg-blue-500 min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-300">+ New <span className="text-blue-100 font-normal ml-1">{modLabel}N</span></button>
        </div>
      </header>
      <div className="w-full max-w-[1000px] py-5 mx-auto flex-1 flex flex-col" style={{ paddingInline: `min(${prefs.margin}px, 16vw)` }}>
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 mb-3 pb-2">
          {!preview && <>
            <button type="button" aria-keyshortcuts={appleKeys ? "Meta+Shift+Enter" : "Control+Shift+Enter"}
              onClick={anchorExisting} className="min-h-12 rounded-lg border-2 border-cyan-400 bg-cyan-950 px-4 font-semibold text-cyan-100 hover:bg-cyan-900 focus-visible:outline-2 focus-visible:outline-blue-400">
              {pendingAnchor ? `Anchor here: ${pendingAnchor.source.chord}` : "Anchor chord"} <span className="ml-1 font-normal text-cyan-200 text-xs">{anchorShortcut}</span>
            </button>
            <button className={button + " border border-slate-600 text-slate-100"} type="button" aria-expanded={showChord}
              onClick={() => { captureSelection(); cancelMove(); setShowChord(v => !v); setChordMessage(""); }}>+ Chord</button>
          </>}
          <button type="button" className={button} aria-expanded={showLayout} onClick={() => setShowLayout(v => !v)}>Aa</button>
          <div className="ml-auto flex lg:hidden flex-wrap items-center gap-3 text-sm text-slate-300" aria-label="Song analysis">
            <span title="Estimated from chords; not applied automatically">{key ? `${key.tentative ? "Maybe" : "Likely"} ${key.key}` : "Key —"}</span>
            <span className="font-mono text-pink-300 break-all" aria-label={form.length ? `Form: ${form.map(s => s.label).join(", ")}` : "Form: no sections yet"} title={form.map(s => s.label).join(" → ")}>{form.length ? form.map(s => s.code).join("") : "Form —"}</span>
          </div>
        </div>
        {!preview && (pendingAnchor ? <div role="status" className="mb-3 rounded-lg border border-cyan-400/60 bg-cyan-950/60 px-3 py-2 flex flex-wrap items-center gap-2">
          <p className="flex-1 min-w-[170px] text-sm text-cyan-100"><strong>{pendingAnchor.source.chord} selected.</strong> Tap the exact lyric syllable or word, then Anchor here. The original chord stays until you confirm.</p>
          <button type="button" onClick={cancelMove} aria-keyshortcuts="Escape" className={button + " border border-cyan-600"}>Cancel <span className="text-xs">Esc</span></button>
        </div> : <p className="text-xs text-slate-400 mb-3">Select an existing chord, then Anchor chord. To add a new chord use + Chord.</p>)}
        {moveMessage && !preview && <p role="status" className="mb-3 text-sm text-cyan-200">{moveMessage}</p>}
        {showLayout && <div className="flex flex-wrap gap-4 mb-3 border border-white/10 rounded-lg p-3" aria-label="Writing layout">
          <label className="flex flex-col flex-1 min-w-[135px] text-sm gap-1">Font size · {prefs.fontSize}px
            <input type="range" aria-label="Font size" min={16} max={36} step={2} value={prefs.fontSize}
              className="min-h-11 w-full accent-blue-400" onChange={e => changePref("fontSize", Number(e.target.value))} />
          </label>
          <label className="flex flex-col flex-1 min-w-[135px] text-sm gap-1">Side margins · {prefs.margin}px
            <input type="range" aria-label="Side margins" min={4} max={96} step={4} value={prefs.margin}
              className="min-h-11 w-full accent-blue-400" onChange={e => changePref("margin", Number(e.target.value))} />
          </label>
          <p className="basis-full text-xs text-slate-400">Layout is saved on this device. Margins are capped on small screens to leave writing space.</p>
        </div>}
        {showChord && !preview && <div className="border border-white/10 rounded-lg p-3 mb-3">
          <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); anchorChord(); }}>
            <input aria-label="Chord symbol" value={chord} onChange={e => setChord(e.target.value)} placeholder="e.g. G/B"
              autoCapitalize="none" spellCheck={false} className="min-h-11 w-28 rounded bg-slate-800 px-3 text-lg focus-visible:outline-2 focus-visible:outline-blue-400" />
            <button disabled={!validWriterChord(chord.trim())} type="submit" className="min-h-11 bg-blue-600 disabled:opacity-40 rounded-lg px-3 text-sm font-semibold">Anchor</button>
            <button type="button" onClick={detachChord} className={button}>Detach line</button>
          </form>
          <p className="text-xs text-slate-400 mt-2">Put the cursor before a lyric, then Anchor. [G] stays with the lyric as you type. Detach line converts its anchors into a movable chord row.</p>
          {chordMessage && <p role="alert" className="text-amber-300 text-sm mt-2">{chordMessage}</p>}
        </div>}
        {issues.length > 0 && <p role="status" className="mb-3 text-sm text-amber-300">Chord anchors on line {issues.join(", ")} are too close for a single Charts chord row. Move an anchor or add lyric space before exporting to Charts. Your text stays unchanged.</p>}
        <div className="flex items-center justify-between text-xs mb-4 text-slate-400">
          <span className="font-medium uppercase tracking-widest">Song draft</span>
          <span role="status" className={saveError ? "text-amber-300" : "text-slate-400"}>{saveError ? "Not saved · download a copy" : book ? "Saved on this device" : "Loading..."}</span>
        </div>
        {saveError && <p className="text-sm text-amber-300 mb-3">Browser storage is unavailable. Keep this tab open and download your text before leaving.</p>}
        {showDrafts && <nav aria-label="Saved drafts" className="border border-white/10 rounded-xl mb-4 overflow-hidden">
          {book?.drafts.map(d => <button type="button" key={d.id} className={"w-full min-h-12 flex items-center justify-between px-4 text-left hover:bg-white/10 " + (d.id === book.activeId ? "bg-white/5" : "")}
            onClick={() => { saveDraft(d); setShowDrafts(false); setShowChord(false); cancelMove(); setPreview(false); selection.current = 0; selectionEnd.current = 0; focusEditor(); }}>
            <span className="truncate">{draftTitle(d)}</span><span className="text-xs text-slate-400 ml-3 shrink-0">{new Date(d.updatedAt).toLocaleDateString()}</span>
          </button>)}
        </nav>}
        <div className="flex flex-1 items-start gap-4">
          <div className="flex-1 min-w-0 self-stretch flex flex-col">
        {draft && (preview ?
          <div aria-label="Chord-aware preview" className="font-mono whitespace-pre flex-1 overflow-x-auto min-h-[45vh]"
            style={{ fontSize: prefs.fontSize, lineHeight: 1.7, tabSize: 8 }}>
            {draft.text.split("\n").map((line, i) => <PreviewLine key={i} line={line} />)}
          </div> :
          <textarea key={draft.id} ref={editor} autoFocus aria-label="Song draft" value={draft.text}
            onChange={e => {
              selection.current = e.currentTarget.selectionStart;
              selectionEnd.current = e.currentTarget.selectionEnd;
              if (pendingAnchor) {
                setPendingAnchor(null);
                setMoveMessage("Draft changed. Select the chord again.");
              }
              saveDraft({ ...draft, text: e.currentTarget.value, updatedAt: Date.now() });
            }}
            onSelect={captureSelection} onBlur={captureSelection}
            style={{ fontSize: prefs.fontSize, lineHeight: 1.7, tabSize: 8 }}
            wrap="off" spellCheck={false} placeholder={"Start typing…\n\nC     G     Am     F\nYour lyrics go here."}
            className="flex-1 w-full resize-none bg-transparent focus:outline-none min-h-[52vh] font-mono placeholder:text-slate-600 whitespace-pre overflow-x-auto selection:bg-blue-400 selection:text-slate-950" />)}
          </div>
          <aside className="hidden lg:flex flex-col shrink-0 w-36 border-l border-white/10 pl-4 text-sm text-slate-300 gap-4" aria-label="Song analysis margin">
            <div><span className="text-xs text-slate-400 uppercase tracking-wider">Suggested key</span>
              <p className="mt-1 font-semibold">{key ? `${key.tentative ? "Maybe" : "Likely"} ${key.key}` : "—"}</p>
              {key && <p className="text-xs text-slate-400">Chord-based estimate{key.tentative ? "; ambiguous" : ""}</p>}
            </div>
            <div><span className="text-xs text-slate-400 uppercase tracking-wider">Song form</span>
              <p className="font-mono text-pink-300 break-all mt-1" aria-label={form.length ? `Form: ${form.map(s => s.label).join(", ")}` : "Form: no sections yet"}>{form.map(s => s.code).join("") || "—"}</p>
              <ol className="text-xs text-slate-400 space-y-1 mt-2">{form.map((s, i) => <li key={i}>{s.code} · {s.label}</li>)}</ol>
            </div>
          </aside>
        </div>
        <footer className="border-t border-white/10 mt-5 pt-3 pb-[env(safe-area-inset-bottom)]">
          <details className="text-sm text-slate-400">
            <summary className="cursor-pointer min-h-11 flex items-center">More · export and open in Charts</summary>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!canChart || saveError} onClick={openCharts} className={button + " border border-slate-700 disabled:opacity-40"}>Open in Charts…</button>
              <button type="button" disabled={!canChart} onClick={exportFile} className={button + " disabled:opacity-40"}>Download chart</button>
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
