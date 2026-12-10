// Pure, shared contract for count-only Charts diagnostic batches. No free text.
export const DIAGNOSTIC_EVENTS = [
  "mouse-chart", "mouse-control", "mouse-editor", "touch-chart", "touch-control", "touch-editor",
  "pen-chart", "pen-control", "pen-editor", "arrow-left", "arrow-right", "arrow-up", "arrow-down",
  "modified-left", "modified-right", "modified-up", "modified-down", "enter", "modified-enter", "escape", "tab",
  "open-chord", "open-chord-row", "open-lyrics", "preview", "commit", "cancel", "no-change",
  "local-write", "local-write-failed", "songbook-write", "songbook-write-failed",
  "sync-start", "sync-ack", "sync-queued", "sync-conflict", "sync-failed",
] as const;
export type DiagnosticEvent = typeof DIAGNOSTIC_EVENTS[number];
export const DIAGNOSTIC_TTL_SECONDS = 14 * 86400;

export interface DiagnosticBatch {
  version: 1;
  id: string;
  counts: Partial<Record<DiagnosticEvent, number>>;
  elapsedSeconds: number;
}
const known = new Set<string>(DIAGNOSTIC_EVENTS);

export function parseDiagnosticBatch(input: Record<string, unknown>): DiagnosticBatch | null {
  if (Object.keys(input).sort().join(",") !== "counts,elapsedSeconds,id,version") return null;
  const { version, id, counts, elapsedSeconds } = input;
  if (version !== 1 || typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
  if (typeof elapsedSeconds !== "number" || !Number.isInteger(elapsedSeconds) || elapsedSeconds < 0 || elapsedSeconds > 3600 || elapsedSeconds % 5) return null;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) return null;
  const safe: DiagnosticBatch["counts"] = {};
  let total = 0;
  for (const [key, value] of Object.entries(counts)) {
    if (!known.has(key) || typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 600) return null;
    safe[key as DiagnosticEvent] = value;
    total += value;
  }
  if (!total || total > 600) return null;
  return { version, id, counts: safe, elapsedSeconds };
}
