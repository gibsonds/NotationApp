import { expect, it } from "vitest";
import { readPerformSetlist } from "@/lib/perform-setlist";
import type { SongBankEntry } from "@/lib/song-bank";
import type { Score } from "@/lib/schema";

const score = (title: string, ...lyrics: string[]) => ({
  id: title, title, sections: [{ id: "v", label: "Verse 1", lines: lyrics.map(line => ({ lyrics: line, chords: "" })) }],
} as Score);
const chart = (title: string, id = title): SongBankEntry => ({ id, title, savedAt: 1, score: score(title, "Line") });

it("renders the existing rehearsal layout in order, preserving cue and missing rows", () => {
  const list = score("Rehearsal Setlist", "SET 1 - ALL ELECTRIC", "1. Anywhere I Know", "2. You're All Mine", "3. Seven Years", "", "SET 2", "1. Star to Star - electric", "2. Twig - acoustic");
  const charts = [chart("Anywhere (recovered)"), chart("You’re All Mine"), chart("7 Years"), chart("Star to Star (chords fixed 9:59 PM)"), chart("Twig")];
  const result = readPerformSetlist(list, charts);
  expect(result?.map(group => group.name)).toEqual(["Set 1", "Set 2"]);
  expect(result?.[0].cue).toBe("ALL ELECTRIC");
  expect(result?.flatMap(group => group.rows.map(row => row.song?.id ?? null))).toEqual([null, "You’re All Mine", "7 Years", "Star to Star (chords fixed 9:59 PM)", "Twig"]);
  expect(result?.[1].rows[1].cue).toBe("acoustic");
  expect(readPerformSetlist(list, charts, { "Anywhere I Know": "Anywhere (recovered)" })?.[0].rows[0].song?.title).toBe("Anywhere (recovered)");
  expect(readPerformSetlist(list, charts, { "Anywhere I Know": "other-book" })?.[0].rows[0].song).toBeNull();
});

it("never guesses between duplicates or turns ordinary songs into setlists", () => {
  expect(readPerformSetlist(score("Song", "1. Twig"), [chart("Twig")])).toBeNull();
  expect(readPerformSetlist(score("Setlist", "Set 1", "1. Twig"), [chart("Twig", "a"), chart("Twig", "b")])?.[0].rows[0].song).toBeNull();
});

it("links a uniquely verified recovered chart, not a title prefix alone", () => {
  const list = score("Rehearsal Setlist", "Set 1", "1. Anywhere I Know");
  const match = chart("Anywhere (recovered)");
  match.score = score("Anywhere", "Anywhere I know ");
  expect(readPerformSetlist(list, [match])?.[0].rows[0].song?.id).toBe(match.id);
  expect(readPerformSetlist(list, [match, { ...match, id: "alternate" }])?.[0].rows[0].song).toBeNull();
});
