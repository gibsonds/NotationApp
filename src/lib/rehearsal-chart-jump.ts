import { AUTH_ENABLED, getSnapshot } from "./auth";
import type { Score } from "./schema";
import type { SongBankEntry } from "./song-bank";
import { songbookScopeIsCurrent, songbookStorageKey } from "./songbook-storage";

export type RehearsalChartJump = {
  chartId: string;
  bookId?: string;
  sectionId?: string;
  sectionLabel?: string;
  elapsedMs: number;
  sessionId: string;
  owner: string;
  addAnnotation?: boolean;
};
export type RehearsalChartJumpResult = {ok:true} | {ok:false;message:string};
export type RehearsalChartDestination = RehearsalChartJump & { nonce:number };
type JumpListener = (request: RehearsalChartJump) => RehearsalChartJumpResult;
let jumpListener: JumpListener | undefined;
export function subscribeRehearsalChartJump(listener: JumpListener) {
  jumpListener = listener;
  return () => { if (jumpListener === listener) jumpListener = undefined; };
}
export function requestRehearsalChartJump(request: RehearsalChartJump): RehearsalChartJumpResult {
  if (!request.chartId?.trim() || !request.sessionId?.trim() || !Number.isFinite(request.elapsedMs) || request.elapsedMs < 0) {
    return {ok:false,message:"This point in the recording has no chart link."};
  }
  return jumpListener?.(request) ?? {ok:false,message:"The chart view isn’t ready. Try again in a moment."};
}

export function rehearsalChartOwner(bookId?: string): string | null {
  if (!songbookScopeIsCurrent()) return null;
  if (!AUTH_ENABLED) return bookId ? null : "local-device";
  const auth = getSnapshot();
  return auth.status === "signed-in" && auth.verifiedAccount && bookId &&
    auth.activeSongbookId === bookId && auth.memberships.some(b => b.songbookId === bookId)
    ? "account:"+auth.verifiedAccount.sub : null;
}

/** IDs are scoped to the active book. Some older log rows identify the
 * score instead of the saved chart. Match that ID only if unambiguous. */
export function rehearsalChartTarget(chartId: string, songs: SongBankEntry[], open: {chartId?:string|null;score:Score|null}) {
  const saved = songs.find(s => s.id === chartId);
  if (open.score && open.chartId === chartId) return {id:chartId,score:open.score,alreadyOpen:true};
  if (saved) return {id:saved.id,score:saved.score,alreadyOpen:false};
  const byScore = songs.filter(s => s.score?.id === chartId);
  if (byScore.length > 1) return null;
  if (open.score?.id === chartId && (!byScore.length || byScore[0].id === open.chartId)) {
    return {id:open.chartId || chartId,score:open.score,alreadyOpen:true};
  }
  const match = byScore[0];
  return match ? {id:match.id,score:match.score,alreadyOpen:false} : null;
}

/** A legacy pixel offset is not portable across font, device or layout.
 * Record semantic hints from visible sections instead. */
export function readPerformRehearsalSection(container: HTMLElement): {sectionId:string;sectionLabel?:string} | undefined {
  const frame = container.getBoundingClientRect();
  const x = frame.left + frame.width / 4;
  const y = frame.top + frame.height / 3;
  let nearest = Infinity, match: HTMLElement | undefined;
  for (const node of container.querySelectorAll<HTMLElement>("[data-rehearsal-section]")) {
    if (!node.dataset.rehearsalSection) continue;
    const box = node.getBoundingClientRect();
    if (box.bottom <= frame.top || box.top >= frame.bottom || box.right <= frame.left || box.left >= frame.right) continue;
    const vertical = Math.max(box.top - y, y - box.bottom, 0);
    const horizontal = Math.max(box.left - x, x - box.right, 0);
    const dist = vertical + 2 * horizontal;
    if (dist < nearest) {nearest = dist; match = node;}
  }
  const sectionId = match?.dataset.rehearsalSection;
  return sectionId ? {sectionId,sectionLabel:match?.dataset.rehearsalSectionLabel} : undefined;
}

export type RehearsalChartNote = {
  id: string;
  sessionId: string;
  atMs: number;
  sectionId?: string;
  text: string;
};
function noteKey(chartId:string) {
  return songbookStorageKey("notation-app-private-rehearsal-chart-notes:"+encodeURIComponent(chartId));
}
export function readRehearsalChartNotes(chartId:string, bookId?:string): RehearsalChartNote[] {
  if (!rehearsalChartOwner(bookId)) return [];
  try {
    const raw:unknown = JSON.parse(localStorage.getItem(noteKey(chartId)) ?? "[]");
    return Array.isArray(raw) ? raw.filter(n => n && typeof n.id === "string" && typeof n.sessionId === "string"
      && Number.isFinite(n.atMs) && n.atMs >= 0 && typeof n.text === "string" && !!n.text.trim()
      && (n.sectionId === undefined || typeof n.sectionId === "string")).slice(0,150) : [];
  } catch { return []; }
}
export function saveRehearsalChartNote(destination: RehearsalChartJump, text: string) {
  const value=text.trim();
  if (!value || value.length > 500 || !Number.isFinite(destination.elapsedMs) || destination.elapsedMs < 0) return false;
  if (rehearsalChartOwner(destination.bookId) !== destination.owner) return false;
  const notes=readRehearsalChartNotes(destination.chartId,destination.bookId);
  if (notes.length >= 150) return false;
  try {
    const note:RehearsalChartNote={id:crypto.randomUUID(),sessionId:destination.sessionId,atMs:Math.round(destination.elapsedMs),
      sectionId:destination.sectionId,text:value};
    localStorage.setItem(noteKey(destination.chartId),JSON.stringify([...notes,note]));
    return true;
  } catch {return false;}
}
