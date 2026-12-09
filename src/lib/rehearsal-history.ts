import {
  listRehearsals,
  readEventLog,
  type RehearsalEvent,
  type RehearsalSession,
} from "./rehearsal-recording";
import { rehearsalTimeline, type ReviewSpan } from "./rehearsal-review";

export type RehearsalSong = { title: string; chartId?: string; bookId?: string };
export type RehearsalHistoryEntry = {
  session: RehearsalSession;
  spans: ReviewSpan[];
};

export function matchingRehearsalSpans(
  session: RehearsalSession,
  events: RehearsalEvent[],
  song: Pick<RehearsalSong, "chartId" | "bookId">,
): ReviewSpan[] {
  if (!song.chartId) return [];
  const local = events.filter(event => event?.sessionId === session.id);
  const stop = local.filter(event =>
    event.kind === "stop" && Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0,
  ).at(-1)?.elapsedMs;
  const duration = stop ?? ((session.endedAt ?? session.startedAt) - session.startedAt);
  return rehearsalTimeline(local, duration).spans.filter(span =>
    !span.setlist && span.chartId === song.chartId && span.bookId === song.bookId,
  );
}

export async function findRehearsalHistory(
  current: Pick<RehearsalSession, "owner" | "id">,
  song: Pick<RehearsalSong, "chartId" | "bookId">,
  signal?: AbortSignal,
): Promise<{ entries: RehearsalHistoryEntry[]; skipped: number }> {
  if (!song.chartId || signal?.aborted) return { entries: [], skipped: 0 };
  const sessions = (await listRehearsals(current.owner))
    .filter(session => session.owner === current.owner && session.id !== current.id
      && session.state !== "recording" && session.bytes > 0)
    .sort((a, b) => b.startedAt - a.startedAt);
  const entries: RehearsalHistoryEntry[] = [];
  let skipped = 0;
  // Read only local event metadata, and only once the user opens this song's
  // history. Do not touch recording blobs or list data across account owners.
  for (const session of sessions) {
    if (signal?.aborted) break;
    try {
      const log = JSON.parse(await (await readEventLog(current.owner, session.id)).text());
      if (log?.format !== "charts-rehearsal-v1" || !Array.isArray(log.events)) {
        skipped++;
        continue;
      }
      const spans = matchingRehearsalSpans(session, log.events, song);
      if (spans.length) entries.push({ session, spans });
    } catch {
      // A damaged log or a take deleted mid-scan shouldn't hide other finds.
      skipped++;
    }
  }
  return { entries, skipped };
}
