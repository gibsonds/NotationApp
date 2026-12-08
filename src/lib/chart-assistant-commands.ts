import type { ChordChartSection, ScorePatch } from "@/lib/schema";

interface CommandResult {
  patches: ScorePatch[];
  message: string;
}

const labelKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/** Copy chord overlays to the same line positions, never touching lyrics or inserting rows. */
export function copySectionChordsCommand(
  prompt: string,
  sections: ReadonlyArray<ChordChartSection>,
): CommandResult | null {
  const match = /^copy (?:the )?chords from (.+?) (?:to|into) (.+?)[.!]?$/i.exec(prompt.trim());
  if (!match) return null;
  const fail = (message: string): CommandResult => ({ patches: [], message });
  const find = (label: string) => sections.filter(s => labelKey(s.label) === labelKey(label));
  const sources = find(match[1]);
  const targets = find(match[2]);
  if (sources.length !== 1 || targets.length !== 1) {
    return fail("I need two unique section names as they appear in the chart. No chords changed.");
  }
  const [source] = sources;
  const [target] = targets;
  if (source.id === target.id) return fail("Choose a different destination section. No chords changed.");

  const chordRows = source.lines.flatMap((line, lineIdx) =>
    line.chords.trim() ? [{ chords: line.chords, lineIdx }] : [],
  );
  if (!chordRows.length) return fail(`${source.label} has no chords to copy.`);
  if (chordRows.some(({ lineIdx }) => lineIdx >= target.lines.length)) {
    return fail(`${target.label} does not have enough lines for the chord positions in ${source.label}. No chords changed.`);
  }
  const patches: ScorePatch[] = chordRows.flatMap(({ chords, lineIdx }) =>
    target.lines[lineIdx].chords === chords
      ? []
      : [{ op: "update_section_line", sectionId: target.id, lineIdx, chords }],
  );
  if (!patches.length) return fail(`${target.label} already has those chords.`);
  return {
    patches,
    message: `Copied chords from ${source.label} to ${target.label}. Lyrics unchanged.`,
  };
}
