"use client";

import { useEffect, useRef, useState } from "react";
import type { Score } from "@/lib/schema";
import { getSongs } from "@/lib/song-bank";
import { songbookScopeIsCurrent } from "@/lib/songbook-storage";
import { MAX_BASS_PACK_BYTES, alignmentFingerprint, bassReferenceJpeg, metadataReview, parseBassPack, readBassLibrary, sectionReview, suggestedLinks, writeBassLibrary, type BassLibrary, type BassPack } from "@/lib/bass-part";

const button = "min-h-11 px-3 rounded-lg border border-gray-600 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500";
const primary = `${button} bg-blue-600 text-white hover:bg-blue-700 border-blue-600`;
const secondary = `${button} text-gray-700 hover:bg-gray-100 border-gray-300`;

/** Bass-reference review is intentionally separate from the score store.
 * It follows a stable saved song ID, cannot write shared charts, and has no
 * cloud or sharing API. Private records are scoped by verified book/account. */
export default function BassPartReview({ score, songId, scope, open, onOpenChange, onJump }: { score: Score; songId: string; scope: string; open: boolean; onOpenChange: (open:boolean)=>void; onJump: (sectionId:string, message:string)=>void }) {
  const setOpen = onOpenChange;
  const [library, setLibrary] = useState<BassLibrary | null>(null);
  const [pending, setPending] = useState<BassPack | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const [onlyReview, setOnlyReview] = useState(false);
  const [fullSheet,setFullSheet] = useState(false);
  const [sourceImage,setSourceImage] = useState<{refId:string;url:string}|null>(null);
  const file = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const liveScope = useRef(scope); liveScope.current = scope;
  useEffect(() => {
    let cancelled = false;
    if (!open) return;
    setReady(false); setLibrary(null); setPending(null); setChoice(""); setError("");
    readBassLibrary(scope).then(value => { if (!cancelled) { setLibrary(value); setReady(true); } }, e => { if (!cancelled) { setError(e.message); } });
    return () => {cancelled = true;};
  }, [scope, open]);
  useEffect(() => { setChoice(""); setPending(null); setOpen(false); setFullSheet(false); }, [songId, setOpen]);
  useEffect(() => { if (open) close.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => { if(e.key === "Escape" && !busy) { e.stopPropagation(); setOpen(false); setPending(null); document.querySelector<HTMLButtonElement>('button[aria-label="Open My Songs and songbooks"]')?.focus(); } };
    window.addEventListener("keydown", fn, true); return () => window.removeEventListener("keydown", fn, true);
  }, [open,busy,setOpen]);
  const currentIdentityValid = !open || getSongs().some(s=>s.id===songId && s.score?.id===score.id);
  const linked = currentIdentityValid ? library?.links.find(l=>l.songId===songId) : undefined;
  const ref = library?.pack.references.find(r=>r.id===linked?.refId);
  useEffect(()=>{
    setSourceImage(null);
    if (!open || !ref) return;
    try { const url=URL.createObjectURL(bassReferenceJpeg(ref.pageJpeg)); setSourceImage({refId:ref.id,url}); return ()=>URL.revokeObjectURL(url); }
    catch {setError("The original chart image is invalid; the structured review remains available.");}
  },[open,ref]);
  const fields = ref ? metadataReview(score,ref) : [];
  const alignmentValid = !!linked?.alignment && linked.alignment === alignmentFingerprint(score);
  const sections = ref ? sectionReview(score,ref,alignmentValid) : null;
  const count = fields.filter(f=>f.level === "review").length + (sections?.rows.filter(x=>x.status!=="mapped").length ?? 0) + (sections?.formDifferent ? 1 : 0);
  const proposed = pending ? suggestedLinks(pending,getSongs()) : [];
  async function readFile(f: File | undefined) {
    if(!f) return;
    setError(""); setPending(null);
    try { if(f.size>MAX_BASS_PACK_BYTES) throw new Error("Reference pack is too large (12 MB maximum)."); setPending(parseBassPack(await f.text())); }
    catch(e){setError(e instanceof Error ? `Cannot import this pack: ${e.message.slice(0,300)}` : "Cannot import this pack.");}
    finally {if(file.current) file.current.value="";}
  }
  async function persist(next: BassLibrary) {
    setBusy(true);setError("");
    try {
      if(!songbookScopeIsCurrent() || liveScope.current!==scope || !getSongs().some(s=>s.id===songId && s.score?.id===score.id)) throw new Error("The songbook or saved song changed. Reopen the chart from My Songs.");
      await writeBassLibrary(scope,next);
      if(liveScope.current===scope){setLibrary(next);setPending(null);setChoice("");}
    }catch(e){setError(e instanceof Error?e.message:"Could not save reference.");}
    finally{setBusy(false);}
  }
  function linkChoice(){
    if(!library || !choice || !library.pack.references.some(r=>r.id===choice)) return;
    if(library.links.some(l=>l.refId===choice && l.songId!==songId)){setError("This reference is already linked to another song in this book. Leave that mapping intact.");return;}
    void persist({...library,links:[...library.links.filter(l=>l.songId!==songId),{songId,refId:choice,alignment:alignmentFingerprint(score)}]});
  }
  if(!scope) return null;
  return <>
    {open && <div className="fixed inset-0 z-[110] bg-black/50 flex items-center justify-center p-3 print-hide" onClick={()=>{if(!busy){setOpen(false);setPending(null);document.querySelector<HTMLButtonElement>('button[aria-label="Open My Songs and songbooks"]')?.focus();}}}>
      <section role="dialog" aria-modal="true" aria-label="Bass part" className="bg-white text-gray-900 w-[800px] max-w-[96vw] max-h-[92dvh] rounded-xl shadow-xl flex flex-col" onClick={e=>e.stopPropagation()}>
        <header className="shrink-0 px-5 py-3 border-b flex items-start gap-2 justify-between"><div><h2 className="text-xl font-semibold">Bass part · {score.title}</h2><p className="text-sm text-gray-600">Linked reference review · saved to this device, not shared or synced. {ref && `${count} review hints.`}</p></div><button ref={close} onClick={()=>{setOpen(false);setPending(null);document.querySelector<HTMLButtonElement>('button[aria-label="Open My Songs and songbooks"]')?.focus();}} disabled={busy} className={secondary}>Close (Esc)</button></header>
        <div className="overflow-y-auto p-5 space-y-4 min-h-0">
          {!ready&&!error&&<p role="status">Loading local references…</p>}
          {error&&<p role="alert" className="text-red-700 whitespace-pre-wrap">{error}</p>}
          {!currentIdentityValid && <p role="alert" className="text-amber-800">Reopen this saved chart from My Songs to confirm its identity before reviewing or linking references.</p>}
          {ready && currentIdentityValid && <><input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={e=>void readFile(e.target.files?.[0])}/>
            <div className="flex flex-wrap items-center gap-2"><button disabled={busy} className={ref?secondary:primary} onClick={()=>file.current?.click()}>{library ? "Import another reference pack" : "Import bass reference pack"}</button>{library&&<span className="text-sm text-gray-600">{library.links.length}/{library.pack.references.length} linked · {library.pack.title}</span>}{ref && library && <button disabled={busy} className={secondary} onClick={()=>void persist({...library,links:library.links.filter(l=>l.songId!==songId)})}>Unlink this song (keep source)</button>}</div>
          </>}
          {currentIdentityValid && pending && <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2"><h3 className="font-semibold">Review import: {pending.title}</h3><p className="text-sm">{pending.references.length} source charts; {proposed.length} unambiguous matches in this songbook. Other references can be linked manually. {library?"Import replaces this device's existing pack and links, not master charts.":"No master charts will be edited."}</p><ul className="text-sm max-h-32 overflow-auto">{pending.references.map(r=><li key={r.id}>{r.title} · {proposed.some(p=>p.refId===r.id)?`✓ ${getSongs().find(s=>s.id===proposed.find(p=>p.refId===r.id)?.songId)?.title??"Match"}`:"? Manual link"}</li>)}</ul><div className="flex gap-2"><button className={primary} disabled={busy} onClick={()=>void persist({pack:pending,links:proposed})}>{library?"Replace local pack":"Import & link matches"}</button><button className={secondary} onClick={()=>setPending(null)}>Cancel</button></div></div>}
          {currentIdentityValid && !ref && !pending && library && <div className="bg-gray-50 border rounded-xl p-4 space-y-2"><p className="font-medium">No bass part linked to this saved song yet.</p><p className="text-sm text-gray-600">Select the correct reference. It will stay linked by song ID even if the master title changes.</p><label className="block text-sm font-medium" htmlFor="bass-part-choice">Reference chart</label><select id="bass-part-choice" className="w-full p-3 rounded border" value={choice} onChange={e=>setChoice(e.target.value)}><option value="">Choose a reference…</option>{library.pack.references.map(r=><option key={r.id} value={r.id} disabled={library.links.some(l=>l.refId===r.id&&l.songId!==songId)}>{r.title}</option>)}</select><button disabled={!choice||busy} className={primary} onClick={linkChoice}>Link to this song</button></div>}
          {currentIdentityValid&&!ref&&!pending&&!library&&ready&&<p className="text-sm text-gray-600">Import the supplied bass charts pack once. Open a saved song to compare its reference with the current main chart.</p>}
          {ref&&sections&&<>
            {!alignmentValid && <div role="status" className="rounded-lg bg-amber-50 border border-amber-300 p-3 space-y-2"><p className="font-semibold">Needs recheck: the master arrangement changed.</p><p className="text-sm">The reference and all cues are retained, but section matches are withheld so they cannot move to a different chorus or ending.</p><button className={primary} disabled={busy} onClick={()=>library && void persist({...library,links:library.links.map(l=>l.songId===songId?{...l,alignment:alignmentFingerprint(score)}:l)})}>Recheck section matches</button></div>}
            <div className="rounded-xl border p-3"><h3 className="font-semibold">Chart details</h3>{ref.sourceNote&&<p className="text-sm text-gray-600 mt-1">{ref.sourceNote}</p>}<div className="grid gap-2 mt-2">{fields.map(f=><div key={f.field} className={`rounded-lg p-3 ${f.level==="match"?"bg-gray-50":f.level==="counting"?"bg-blue-50 border border-blue-200":"bg-amber-50 border border-amber-200"}`}><div className="font-semibold text-sm">{f.field} · {f.level==="match"?"Close / same":f.level==="counting"?"Likely counting difference":"Review"}</div><div className="grid grid-cols-2 gap-2 text-sm"><div><span className="text-gray-500">Main:</span> {f.main}</div><div><span className="text-gray-500">Bass:</span> {f.part}</div></div><p className="text-xs text-gray-600 mt-1">{f.explanation}</p></div>)}</div></div>
            <div className={`grid grid-cols-1 gap-4 items-start ${fullSheet?"":"sm:grid-cols-[1fr_1fr]"}`}><div className="min-w-0"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Original bass chart</h3><button className={secondary} onClick={()=>setFullSheet(v=>!v)}>{fullSheet?"Back to comparison":"Full bass sheet"}</button></div><p className="text-xs text-gray-500 break-words mb-2">{ref.sourceName} · page 1</p>{/* Exact raster reference, with no inferred marks or external fetches. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {sourceImage?.refId===ref.id && <img src={sourceImage.url} alt={`Original bass chart for ${ref.title}`} className="w-full h-auto border rounded"/>}</div><div className={`${fullSheet?"hidden":""} min-w-0 space-y-2`}><div className="flex flex-wrap gap-2 items-center justify-between"><h3 className="font-semibold">Section review</h3><label className="text-sm flex gap-2 items-center min-h-11"><input type="checkbox" checked={onlyReview} onChange={e=>setOnlyReview(e.target.checked)}/> Review only</label></div>{(!ref.formComplete||sections.formDifferent)&&<p className="text-sm bg-amber-50 border border-amber-300 p-3 rounded-lg">{!ref.formComplete?"Reference is an incomplete road map; do not infer the full order.":"Section order or labels differ. Check the arrangement and repeats."}</p>}{sections.unmatchedMain.length>0&&<p className="text-sm text-gray-600 break-words">Main sections not mapped: {sections.unmatchedMain.join(" · ")}</p>}{sections.rows.filter(r=>!onlyReview||r.status!=="mapped").map(r=><article key={r.refIndex} className={`border rounded-lg p-3 ${r.status==="mapped"?"bg-gray-50":"border-amber-300 bg-amber-50"}`}><div className="text-sm font-semibold">{r.label} {r.masterLabel?`↔ ${r.masterLabel}`:"· alignment needed"}</div><p className="text-xs text-gray-600">{r.explanation}</p>{r.cue&&<p className={`text-sm mt-1 ${r.cueType==="bass"?"text-blue-700":"text-amber-900"}`}>{r.cueType==="bass"?"Bass cue":"Review cue"}: {r.cue}</p>}{r.missingLabels.length>0&&<p className="text-sm font-medium text-amber-900 mt-1">Check symbols: {r.missingLabels.join(", ")}</p>}{r.masterChords.length>0&&<p className="text-xs text-gray-600 break-words mt-1">Main symbols: {[...new Set(r.masterChords)].join(" · ")}</p>}{r.masterId&&<button className={`${secondary} mt-2`} onClick={()=>{setOpen(false);onJump(r.masterId!,r.cue??(r.missingLabels.length?`Check: ${r.missingLabels.join(", ")}`:r.explanation));}}>Highlight main section</button>}</article>)}</div></div>
            <p className="text-xs text-gray-500">These are review hints, not verified errors. Chart symbols may indicate bass riffs or voicings rather than shared harmony. No automatic changes are made.</p>
          </>}
        </div>
        <footer className="shrink-0 px-5 py-3 border-t flex justify-end"><button className={secondary} disabled={busy} onClick={()=>{setOpen(false);setPending(null);document.querySelector<HTMLButtonElement>('button[aria-label="Open My Songs and songbooks"]')?.focus();}}>Close (Esc)</button></footer>
      </section>
    </div>}
  </>;
}
