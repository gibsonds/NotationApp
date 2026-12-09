"use client";

import { useEffect, useRef, useState } from "react";
import { getSnapshot, loadMe } from "@/lib/auth";
import { songbookScopeIsCurrent } from "@/lib/songbook-storage";
import { cloudGetSong, cloudPutSong, isConflictError } from "@/lib/song-cloud";
import { applyPatch } from "@/lib/patches";
import { buildChartTask, findSection, MAX_DRAFT, readChartDraft } from "@/lib/chart-ai-exchange";
import { getSongs, updateSong } from "@/lib/song-bank";
import type { Score } from "@/lib/schema";
import { useScoreStore } from "@/store/score-store";
import { expandTabs } from "@/lib/chord-line";

const EXPIRES_MS = 45 * 60 * 1000;
const button = "min-h-11 rounded-lg px-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-40";
const gray = button + " text-gray-700 hover:bg-gray-100";
const blue = button + " bg-blue-600 text-white hover:bg-blue-700";
const input = "block w-full rounded-md border border-gray-300 p-2 focus:outline-none focus:ring-2 focus:ring-blue-500";

type Scope = { sub: string; book: string; song: string; score: Score };
type Exchange = { request: string; section: string; scope: Scope; version: string; expires: number; text: string };

function currentScope(): Scope {
  const { verifiedAccount, activeSongbookId } = getSnapshot();
  const { score, uiState } = useScoreStore.getState();
  if (!verifiedAccount || !activeSongbookId || !score || !uiState.currentSongId || !songbookScopeIsCurrent())
    throw new Error("Sign in and open an existing songbook chart first.");
  return { sub: verifiedAccount.sub, book: activeSongbookId, song: uiState.currentSongId, score };
}

function assertSameScope(expected: Scope) {
  const now = currentScope();
  if (now.sub !== expected.sub || now.book !== expected.book || now.song !== expected.song)
    throw new Error("The account, songbook, or chart changed. Start a new request.");
  if (now.score !== expected.score) throw new Error("This chart changed. Start a new request.");
}

function normalized(value: Score) {
  return {
    ...value,
    sections: value.sections.map(section => ({
      ...section, lines: section.lines.map(line => ({
        ...line, chords: expandTabs(line.chords ?? ""), lyrics: expandTabs(line.lyrics ?? ""),
      })),
    })),
  };
}

function canonical(value: Score) {
  return JSON.stringify(normalized(value), (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item);
}

async function liveEditor(scope: Scope) {
  const memberships = await loadMe();
  assertSameScope(scope);
  if (!memberships.some(member => member.songbookId === scope.book && (member.role === "editor" || member.role === "owner")))
    throw new Error("You need editing access to this songbook to use AI Drafts.");
}

function errorText(error: unknown) {
  if (isConflictError(error)) return "The saved chart changed. Reopen the current chart and start a new request.";
  if (!(error instanceof Error)) return "Charts couldn't complete that action.";
  if (/^HTTP 400:.*Invalid identifier/.test(error.message)) return "The server can’t safely save drafts yet. Keep your draft and try after Charts updates.";
  if (/^HTTP (401|403|404):/.test(error.message)) return "This chart is no longer available to edit. Reopen it from My Songs.";
  if (/^HTTP 5|TypeError:|NetworkError|AbortError/.test(error.message)) return "Charts couldn't confirm that action. Reopen the chart before trying again.";
  return error.message;
}

export default function ChartAIExchangeDialog({ onClose }: { onClose: () => void }) {
  const { score } = useScoreStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const taskOutput = useRef<HTMLTextAreaElement>(null);
  const [section, setSection] = useState("");
  const [task, setTask] = useState("");
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [reply, setReply] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof readChartDraft> | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  function resetRequest() {
    setExchange(null); setReply(""); setPreview(null); setError(""); setStatus("");
  }

  async function makeRequest() {
    setBusy(true); setError(""); setStatus("");
    try {
      const scope = currentScope();
      await liveEditor(scope);
      const cloud = await cloudGetSong(scope.song);
      assertSameScope(scope);
      if (!cloud.version || cloud.id !== scope.song || canonical(cloud.score) !== canonical(scope.score))
        throw new Error("Save or reopen the latest version of this chart before preparing an AI draft.");
      const request = crypto.randomUUID();
      const selected = findSection(scope.score, section);
      const text = buildChartTask(selected, task.trim(), request);
      setExchange({ request, section: selected.id, scope, version: cloud.version, expires: Date.now() + EXPIRES_MS, text });
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  function checkedDraft() {
    if (!exchange || Date.now() >= exchange.expires) throw new Error("This request expired. Start a new request.");
    assertSameScope(exchange.scope);
    return readChartDraft(reply, exchange.request, findSection(exchange.scope.score, exchange.section));
  }

  function review() {
    setPreview(null); setError(""); setStatus("");
    try {
      const draft = checkedDraft();
      if (!draft.changes.length) setStatus("The draft doesn’t change any lines.");
      else setPreview(draft);
    } catch (error) { setError(errorText(error)); }
  }

  async function apply() {
    if (!exchange || !preview?.changes.length || busy) return;
    setBusy(true); setError(""); setStatus("");
    try {
      const scope = exchange.scope;
      await liveEditor(scope);
      const cloud = await cloudGetSong(scope.song);
      const draft = checkedDraft();
      if (cloud.version !== exchange.version || cloud.id !== scope.song)
        throw new Error("The saved chart changed. Reopen the current chart and start a new request.");
      if (JSON.stringify(draft.changes) !== JSON.stringify(preview.changes))
        throw new Error("The draft changed after review. Review it again before applying.");
      const next = draft.patches.reduce(applyPatch, scope.score);
      const savedScore = draft.patches.reduce(applyPatch, cloud.score);
      const result = await cloudPutSong({
        id: scope.song, title: cloud.title, folder: cloud.folder ?? null, score: savedScore,
        expectedVersion: exchange.version, expectedSubject: scope.sub, atomicCompare: true,
      });
      // Don't overwrite a different editor state if the tab changed while the
      // authorized save was already in flight.
      try {
        assertSameScope(scope);
        if (getSongs().some(entry => entry.id === scope.song)) {
          updateSong(scope.song, { score: next, cloudVersion: result.version, savedAt: result.savedAt, pendingSync: false });
        }
        useScoreStore.getState().applyPatches(draft.patches);
      } catch { /* The server save was confirmed; the new editor state is untouched. */ }
      resetRequest();
      setSaved(true);
      setStatus("Draft applied and saved to the songbook.");
    } catch (error) {
      setPreview(null); setError(errorText(error));
    } finally { setBusy(false); }
  }

  async function copy() {
    if (!exchange) return;
    try {
      if (Date.now() >= exchange.expires) throw new Error("This request expired. Start a new request.");
      assertSameScope(exchange.scope);
      setError("");
      try {
        await navigator.clipboard.writeText(exchange.text);
        setStatus("Copied. Paste this into the AI you choose.");
      } catch {
        taskOutput.current?.focus(); taskOutput.current?.select();
        setStatus("Task selected. Use your browser’s Copy command.");
      }
    } catch (error) { setError(errorText(error)); }
  }

  return (
    <dialog ref={dialog} aria-labelledby="chart-ai-drafts-title" onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[560px] max-w-[92vw] max-h-[88dvh] rounded-xl bg-white text-gray-900 shadow-xl backdrop:bg-black/40">
      <div className="flex items-center justify-between border-b px-5 py-2">
        <h2 id="chart-ai-drafts-title" className="font-semibold">AI Drafts</h2>
        <button type="button" className={gray} onClick={onClose} disabled={busy}>Close</button>
      </div>
      <div className="space-y-4 p-5">
        {!saved && !exchange && <>
          <p className="text-sm text-gray-600">Copy one section to the AI you choose, then paste its suggestions here. Charts doesn’t send anything, and the AI never gets access to your account or songbook. Only copy material you’re allowed to share.</p>
          <label className="block text-sm font-medium">Chart section
            <select className={input + " min-h-11"} value={section} onChange={event => setSection(event.target.value)} disabled={busy}>
              <option value="">Choose a section</option>
              {score?.sections.map((item, index) => <option key={index} value={item.id}>{index + 1}. {item.label || "Untitled section"}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium">What should the AI work on?
            <textarea className={input} rows={2} maxLength={1200} value={task} onChange={event => setTask(event.target.value)} disabled={busy} placeholder="For example, suggest missing chords without changing the lyrics." />
          </label>
          <button type="button" className={blue} disabled={!section || !task.trim() || busy} onClick={() => void makeRequest()}>Prepare task</button>
        </>}
        {!saved && exchange && <>
          <p className="text-sm text-gray-600">Paste the task into your AI. Bring its reply back to this window within 45 minutes. Closing this dialog cancels the draft request here, but won’t remove anything you already sent to the AI.</p>
          <label className="block text-sm font-medium">Task to share
            <textarea ref={taskOutput} className={input + " font-mono"} rows={3} readOnly value={exchange.text} />
          </label>
          <button type="button" className={gray} onClick={() => void copy()} disabled={busy}>Copy task</button>
          <button type="button" className={gray} onClick={resetRequest} disabled={busy}>Start over</button>
          <label className="block text-sm font-medium">Paste AI reply
            <textarea className={input + " font-mono"} rows={3} maxLength={MAX_DRAFT} value={reply}
              onChange={event => { setReply(event.target.value); setPreview(null); setError(""); setStatus(""); }} disabled={busy} />
          </label>
          {!preview && <button type="button" className={blue} disabled={!reply.trim() || busy} onClick={review}>Review changes</button>}
          {preview && <div className="space-y-3">
            <h3 className="font-medium">Review changes</h3>
            <div className="max-h-[26dvh] space-y-2 overflow-auto rounded-md border p-2">
              {preview.changes.map(item => <div key={item.line + item.field} className="text-sm">
                <p className="font-medium">Line {item.line} · {item.field}</p>
                <div className="grid grid-cols-[auto_1fr] gap-x-2">
                  <span>Before</span><code dir="auto" className="min-w-0 whitespace-pre-wrap break-all rounded bg-red-50">{item.before || "(empty)"}</code>
                  <span>After</span><code dir="auto" className="min-w-0 whitespace-pre-wrap break-all rounded bg-green-50">{item.after || "(empty)"}</code>
                </div>
              </div>)}
            </div>
            <button type="button" className={blue} onClick={() => void apply()} disabled={busy}>{busy ? "Saving…" : "Apply and save"}</button>
          </div>}
        </>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {status && <p role="status" className="text-sm text-gray-700">{status}</p>}
      </div>
    </dialog>
  );
}
