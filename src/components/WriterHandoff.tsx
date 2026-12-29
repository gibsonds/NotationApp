"use client";

import { useEffect, useState } from "react";
import { useScoreStore } from "@/store/score-store";
import { saveSnapshot } from "@/lib/autosave";
import { ScoreSchema, type Score } from "@/lib/schema";
import { WRITER_HANDOFF, WRITER_PATH } from "@/lib/songwriting-drafts";

/** Explicit confirmation in the destination; no import or cloud write on mount. */
export default function WriterHandoff({ ready }: { ready: boolean }) {
  const [pending, setPending] = useState<Score | null>(null);
  const [status, setStatus] = useState<"idle" | "busy" | "error">("idle");
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(WRITER_HANDOFF);
      if (raw) {
        const parsed = ScoreSchema.safeParse(JSON.parse(raw));
        if (parsed.success) setPending(parsed.data);
      }
    } catch { /* Original draft remains in Writer. */ }
  }, []);

  if (!pending) return null;
  const dismiss = () => {
    sessionStorage.removeItem(WRITER_HANDOFF);
    setPending(null);
  };
  const openNew = async () => {
    if (!ready || status === "busy") return;
    setStatus("busy");
    try {
      const store = useScoreStore.getState();
      const oldScore = store.score;
      // Record a verified backup before replacing anything in the work area.
      // Do not lose the existing draft if device storage is unavailable.
      if (oldScore) await saveSnapshot(oldScore);
      if (useScoreStore.getState().score !== oldScore) throw new Error("Chart changed during backup");
      const fromWriter = ScoreSchema.parse({ ...pending, id: crypto.randomUUID() });
      store.reset();
      store.setScore(fromWriter);
      dismiss();
    } catch {
      setStatus("error");
    }
  };
  return <div role="region" aria-label="Songwriter import" className="bg-blue-50 border-b border-blue-200 text-slate-900 flex flex-wrap items-center gap-3 px-4 py-2">
    <p className="text-sm flex-1">Writer draft: <strong>{pending.title}</strong>. Open as a new, unsaved chart. The current chart will be backed up first.</p>
    {!ready && <span className="text-xs">Sign in to Charts to continue.</span>}
    {status === "error" && <span role="alert" className="text-red-800 text-xs">Could not safely back up the current chart. Nothing was replaced. Try again or return to Writer.</span>}
    <a href={WRITER_PATH} className="text-sm min-h-11 inline-flex items-center px-3">Return to Writer</a>
    <button type="button" onClick={dismiss} className="text-sm min-h-11 px-3 rounded hover:bg-slate-200">Dismiss</button>
    <button type="button" disabled={!ready || status === "busy"} onClick={() => void openNew()} className="bg-blue-700 disabled:opacity-40 text-white rounded min-h-11 px-4 text-sm font-semibold">{status === "busy" ? "Backing up…" : "Open as new chart"}</button>
  </div>;
}
