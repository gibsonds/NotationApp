// Explicit, tab-local diagnostics. Only fixed enums cross this boundary.
import { DIAGNOSTIC_EVENTS, type DiagnosticBatch, type DiagnosticEvent } from "../../infra/lambda/edit-diagnostics-schema";
export type EditTraceEvent = DiagnosticEvent;
const known = new Set<string>(DIAGNOSTIC_EVENTS);
const MAX = 600;
type Entry = { ms: number; event: EditTraceEvent; attempt?: number; revision?: number };
let revisions = new WeakMap<object, number>();
let revisionSequence = 0;
let recording = false;
let start = 0;
let dropped = 0;
let sequence = 0;
let epoch = 0;
let events: Entry[] = [];
let unsent: EditTraceEvent[] = [];
let firstUnsentAt = 0;
let persisted = new WeakSet<object>();
const listeners = new Set<() => void>();
const announce = () => { for (const listener of listeners) listener(); };
export function subscribeEditTrace(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function isEditTraceRecording() { return recording; }
export function editTraceServerSnapshot() { return false; }

export function startEditTrace() {
  recording = true;
  start = performance.now();
  dropped = 0;
  sequence = 0;
  revisions = new WeakMap();
  persisted = new WeakSet();
  revisionSequence = 0;
  epoch += 1;
  events = [];
  unsent = [];
  firstUnsentAt = 0;
  announce();
}
export function stopEditTrace() { recording = false; announce(); }
export function clearEditTrace() { stopEditTrace(); epoch += 1; dropped = 0; events = []; unsent = []; }
export function getEditTraceStatus() { return { recording, count: events.length, dropped }; }

export function recordEditTrace(event: EditTraceEvent, attempt?: number, score?: object) {
  if (!recording || !known.has(event)) return;
  const ms = Math.round((performance.now() - start) / 50) * 50;
  if (events.length === MAX) { events.shift(); dropped += 1; }
  if (!unsent.length) firstUnsentAt = performance.now();
  if (unsent.length < MAX) unsent.push(event);
  const revision = score ? revisions.get(score) : undefined;
  events.push({ ms, event,
    ...(typeof attempt === "number" && Number.isSafeInteger(attempt) && attempt > 0 ? { attempt } : {}),
    ...(revision ? { revision } : {}),
  });
}

export function recordEditTraceCommit(score: object) {
  if (!recording) return;
  revisions.set(score, ++revisionSequence);
  recordEditTrace("commit", undefined, score);
}
export function recordEditTracePersist(score: object | null | undefined, succeeded: boolean) {
  if (!recording || !score || !revisions.has(score) || persisted.has(score)) return;
  if (succeeded) persisted.add(score);
  recordEditTrace(succeeded ? "local-write" : "local-write-failed", undefined, score);
}

export function startEditTraceSync(score?: object) {
  const attempt = recording ? ++sequence : 0;
  const startedEpoch = epoch;
  if (attempt) recordEditTrace("sync-start", attempt, score);
  return (ended: "sync-ack" | "sync-queued" | "sync-conflict" | "sync-failed") => {
    if (attempt && startedEpoch === epoch) recordEditTrace(ended, attempt, score);
  };
}

export function formatEditTrace(): string {
  const counts: Partial<Record<EditTraceEvent, number>> = {};
  for (const { event } of events) counts[event] = (counts[event] ?? 0) + 1;
  return JSON.stringify({ version: 1, dropped, counts, events }, null, 2);
}

export function traceEditingKey(key: string, modified: boolean): EditTraceEvent | undefined {
  switch (key) {
    case "ArrowLeft": return modified ? "modified-left" : "arrow-left";
    case "ArrowRight": return modified ? "modified-right" : "arrow-right";
    case "ArrowUp": return modified ? "modified-up" : "arrow-up";
    case "ArrowDown": return modified ? "modified-down" : "arrow-down";
    case "Enter": return modified ? "modified-enter" : "enter";
    case "Escape": return "escape";
    case "Tab": return "tab";
  }
}

/** Seal a fresh aggregate for upload. The raw event sequence never leaves the tab. */
export function takeEditTraceBatch(): DiagnosticBatch | null {
  if (!recording || !unsent.length || typeof crypto.randomUUID !== "function") return null;
  const counts: DiagnosticBatch["counts"] = {};
  for (const event of unsent) counts[event] = (counts[event] ?? 0) + 1;
  const elapsedSeconds = Math.min(3600, Math.round((performance.now() - firstUnsentAt) / 5000) * 5);
  unsent = [];
  return { version: 1, id: crypto.randomUUID(), counts, elapsedSeconds };
}
