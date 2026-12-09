import type { Score } from "@/lib/schema";
import type { SongBankEntry } from "@/lib/song-bank";

export interface PerformSetRow {
  title: string;
  cue: string;
  song: SongBankEntry | null;
}
export interface PerformSetGroup {
  name: string;
  cue: string;
  rows: PerformSetRow[];
}

// Match case, typography and spelled-out numbers, not partial titles.
// Ambiguous versions are left for the user to choose instead of silently
// opening the wrong arrangement. Only match entries already in this bank.
function titleKey(title: string): string {
  const numbers: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
  return title.normalize("NFKC").toLowerCase().replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ")
    .map(word => numbers[word] ?? word).join(" ");
}

/** Adapt a pasted reference chart in Perform without rewriting the saved score. */
export function readPerformSetlist(score: Score, songs: SongBankEntry[], choices: Record<string, string> = {}): PerformSetGroup[] | null {
  if (!/\bset[ -]?list\b/i.test(score.title ?? "")) return null;
  const groups: PerformSetGroup[] = [];
  let current: PerformSetGroup | undefined;
  const charts = songs.filter(song => song.score.id !== score.id && !!song.score.sections?.length);
  function heading(text: string) {
    const match = text.trim().match(/^set\s+(\d+)\b\s*[:—–-]?\s*(.*)$/i);
    if (!match) return false;
    current = { name: `Set ${match[1]}`, cue: match[2], rows: [] };
    groups.push(current);
    return true;
  }

  for (const section of score.sections ?? []) {
    heading(section.label);
    for (const line of section.lines) {
      for (const text of (line.lyrics || line.chords).split(/\r?\n/)) {
        if (heading(text)) continue;
        const row = text.trim().match(/^\d+[.)]\s+(.+)$/);
        if (!row) continue;
        if (!current) {
          current = { name: "Set 1", cue: "", rows: [] };
          groups.push(current);
        }
        const [title, ...cue] = row[1].split(/\s+[—–-]\s+/);
        const key = titleKey(title);
        const picked = Object.hasOwn(choices, title.trim()) ? choices[title.trim()] : undefined;
        const matches = key ? charts.filter(song => titleKey(song.title) === key) : [];
        const corrected = !matches.length && key ? charts.filter(song => (
          titleKey(song.title.replace(/\s+\(chords fixed[^)]*\)$/i, "")) === key
        )) : [];
        // A recovered entry can carry a shortened title. Only use a unique
        // candidate when its base title starts the requested title and an
        // entire lyric line confirms that title. Never pick a prefix alone.
        const recovered = !matches.length && !corrected.length && key ? charts.filter(song => {
          const base = song.title.match(/^(.+?)\s+\(recovered\)$/i)?.[1];
          if (!base || !key.startsWith(`${titleKey(base)} `)) return false;
          return song.score.sections?.some(section => section.lines.some(line => titleKey(line.lyrics) === key));
        }) : [];
        const candidates = matches.length ? matches : corrected.length ? corrected : recovered;
        const song = charts.find(chart => chart.id === picked) ?? (candidates.length === 1 ? candidates[0] : null);
        current.rows.push({ title: title.trim(), cue: cue.join(" — "), song });
      }
    }
  }
  const nonempty = groups.filter(group => group.rows.length > 0);
  return nonempty.length ? nonempty : null;
}
