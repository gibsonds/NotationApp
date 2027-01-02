import { z } from "zod";
import type { Score, ChordChartSection } from "@/lib/schema";
import { canonicalSongTitle, aliasCanonicalTitle, type SongBankEntry } from "@/lib/song-bank";
import { tokenizeChordLine } from "@/lib/chord-line";

/** Import data only: never part of the shared score or any cloud write. */
const PartSection = z.object({
  label: z.string().min(1).max(120),
  cue: z.string().max(1500).optional(),
  cueType: z.enum(["band", "bass", "review"]).optional(),
  // Explicit chord symbols from the supplied reference, not guessed bass notes.
  chordLabels: z.array(z.string().min(1).max(40)).max(100).optional(),
});
const Part = z.object({
  id: z.string().min(1).max(120), title: z.string().min(1).max(200),
  aliases: z.array(z.string().min(1).max(200)).max(12).default([]),
  key: z.string().min(1).max(20), meter: z.string().regex(/^\d{1,2}\/\d{1,2}$/),
  tempo: z.number().int().min(20).max(300),
  beatUnit: z.enum(["quarter", "eighth", "dotted-quarter", "unknown"]),
  sourceNote: z.string().max(2000).optional(),
  sourceName: z.string().min(1).max(240),
  // A fixed JPEG of the original user-provided page, never HTML/SVG or remote URL.
  pageJpeg: z.string().max(2_000_000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/),
  sections: z.array(PartSection).min(1).max(100),
  formComplete: z.boolean(),
});
const Pack = z.object({ format: z.literal("charts-bass-reference-v1"), title: z.string().min(1).max(200), references: z.array(Part).min(1).max(80) });
export type BassReference = z.infer<typeof Part>;
export type BassPack = z.infer<typeof Pack>;
export type BassLibrary = { pack: BassPack; links: { songId: string; refId: string; alignment?: string }[] };
export const MAX_BASS_PACK_BYTES = 12_000_000;

export function parseBassPack(raw: string): BassPack {
  if (raw.length > MAX_BASS_PACK_BYTES) throw new Error("Reference pack is too large (12 MB maximum).");
  const pack = Pack.parse(JSON.parse(raw));
  if (new Set(pack.references.map(r => r.id)).size !== pack.references.length) throw new Error("Duplicate reference IDs.");
  return pack;
}

/** Decode into a fixed JPEG Blob, never feed imported URL/text into an HTML
 * attribute. Revalidate persisted data before constructing the object URL. */
export function bassReferenceJpeg(value: string): Blob {
  const prefix = "data:image/jpeg;base64,";
  if (!value.startsWith(prefix) || value.length > 2_000_000) throw new Error("Invalid source image.");
  const raw = atob(value.slice(prefix.length));
  const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
  if (bytes.length < 4 || bytes[0]!==0xff || bytes[1]!==0xd8 || bytes[2]!==0xff || bytes[bytes.length-2]!==0xff || bytes[bytes.length-1]!==0xd9) throw new Error("Invalid JPEG source image.");
  return new Blob([bytes], {type:"image/jpeg"});
}

export function suggestedLinks(pack: BassPack, songs: Pick<SongBankEntry,"id"|"title"|"score">[]): BassLibrary["links"] {
  const candidates = pack.references.map(ref => {
    const names = new Set([ref.title, ...ref.aliases].map(canonicalSongTitle));
    const matches = songs.filter(s => !!s.score?.sections?.length && (names.has(canonicalSongTitle(s.title)) ||
      (aliasCanonicalTitle(s.title) !== null && names.has(canonicalSongTitle(aliasCanonicalTitle(s.title)!)))));
    return {refId: ref.id, matches: [...new Set(matches.map(s => s.id))]};
  });
  return candidates.flatMap(r => {
    if (r.matches.length !== 1) return [];
    const songId = r.matches[0];
    return candidates.filter(x => x.matches.includes(songId)).length === 1 ? [{ songId, refId: r.refId, alignment: alignmentFingerprint(songs.find(s=>s.id===songId)!.score) }] : [];
  });
}

const DB = "notationapp-bass-references";
async function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("libraries");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error("Could not open local bass references."));
    req.onblocked = () => reject(new Error("Close other Charts tabs and try again."));
  });
}
/** Explicit verified account/book scope from the mounted editor; don't use a
 * guessed identity, and never expose another book's records. */
export async function readBassLibrary(scope: string): Promise<BassLibrary | null> {
  if (!scope) return null;
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction("libraries", "readonly").objectStore("libraries").get(scope);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => reject(new Error("Could not read local bass references."));
    });
  } finally { db.close(); }
}
export async function writeBassLibrary(scope: string, library: BassLibrary): Promise<void> {
  if (!scope) throw new Error("Open a verified songbook first.");
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("libraries", "readwrite");
      tx.objectStore("libraries").put(library, scope);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error("Bass references were not saved to this device."));
    });
  } finally { db.close(); }
}

export type ReviewLevel = "match" | "counting" | "review";
export interface ReviewItem { field: string; main: string; part: string; level: ReviewLevel; explanation: string }
const normalizedKey = (s: string) => s.toLowerCase().replace(/♯/g,"#").replace(/♭/g,"b").replace(/\s+/g,"");
export function metadataReview(score: Score, ref: BassReference): ReviewItem[] {
  const keyEqual = normalizedKey(score.keySignature) === normalizedKey(ref.key);
  const meterEqual = score.timeSignature === ref.meter;
  const ratio = score.tempo / ref.tempo;
  const close = Math.abs(ratio - 1) <= .05;
  const counting = [0.5, 2, 2/3, 1.5].some(r => Math.abs(ratio / r - 1) <= .10);
  return [
    {field:"Key label",main:score.keySignature,part:ref.key,level:keyEqual?"match":"review",explanation:keyEqual?"Same header label.":"Check sounding key, relative major/minor and capo; different labels do not prove different harmony."},
    {field:"Meter",main:score.timeSignature,part:ref.meter,level:meterEqual?"match":"review",explanation:meterEqual?"Same meter label.":"Check accent grouping and bar counts; equal eighth-note content can have a different feel."},
    {field:"Tempo",main:`${score.tempo} BPM (master beat unit unspecified)`,part:`${ref.tempo} ${ref.beatUnit} BPM`,level:close?"match":counting?"counting":"review",explanation:close?"Numerically close; check actual beat unit if needed.":counting?"Likely different counting pulse (half/double or compound beat). Verify the count; do not change tempo automatically.":"Confirm the live count; a printed or default BPM can differ from the performance."},
  ];
}
/** Canonical section types without assuming the number of bars or repeats. */
export function sectionKind(label: string): string {
  const s = label.toLowerCase().replace(/\bx\s*\d+\b/g,"").trim().replace(/[\s_-]+/g, "").replace(/\d+$/, "");
  if (/^(i|intro|gtrintro|gtrint|acintro|instrumentalintro)$/.test(s)) return "intro";
  if (/^(reintro|reintroc|reint)$/.test(s)) return "reintro";
  if (/^(v|verse)$/.test(s)) return "verse";
  if (/^(c|chorus)$/.test(s)) return "chorus";
  if (/^(pre|prechorus)$/.test(s)) return "prechorus";
  if (/^(b|bridge)$/.test(s)) return "bridge";
  if (/^(sol|solo|guitarsolo)$/.test(s)) return "solo";
  if (/^(out|outro)$/.test(s)) return "outro";
  if (/^(ta|turnaround)$/.test(s)) return "turnaround";
  return s;
}
export function orderedMainSections(score: Score): ChordChartSection[] {
  const sections=score.sections??[];const form=score.form??[];
  const map = new Map(sections.map(s => [s.id, s]));
  if (form.length && form.every(id => map.has(id))) return form.map(id => map.get(id)!);
  return sections;
}
function normalizeChord(token: string): string | null {
  const s = token.replace(/♯/g,"#").replace(/♭/g,"b").replace(/(?:Δ|△)/g,"maj").replace(/^([A-G][#b]?)-/,"$1m").replace(/^([A-G][#b]?)min/,"$1m").replace(/^([A-G][#b]?)M(?=\d)/,"$1maj");
  return /^[A-G][#b]?(?:(?:maj|m|dim|aug|sus|add|omit|no|alt|ø|°|\+|[#b]?\d|[()])*)?(?:\/[A-G][#b]?)?$/.test(s) ? s : null;
}
function mainChords(section: ChordChartSection): string[] {
  return section.lines.flatMap(line => tokenizeChordLine(line.chords ?? "").map(t => normalizeChord(t.text.replace(/^\|+|\|+$/g,""))).filter((x): x is string => !!x));
}
/** Pure structure signature: chord edits can be compared immediately; changes to
 * the arrangement require explicit recheck. Repeated passes retain their IDs
 * and positions, so a newly inserted chorus cannot silently take an old cue. */
export function alignmentFingerprint(score: Score): string {
  return JSON.stringify(orderedMainSections(score).map(s=>[s.id,sectionKind(s.label),s.repeatStart??false,s.repeatEnd??false,s.endingNumber??null,s.navMark??null]));
}
export interface SectionReview {
  refIndex: number; label: string; masterLabel: string | null; masterId: string | null;
  masterChords: string[]; cue?: string; cueType?: "band"|"bass"|"review";
  missingLabels: string[]; status: "mapped"|"review"|"unmapped"; explanation: string;
}
export function sectionReview(score: Score, ref: BassReference, alignmentValid = true): { formDifferent: boolean; rows: SectionReview[]; unmatchedMain: string[] } {
  const main = orderedMainSections(score);
  const types = main.map(s=>sectionKind(s.label));
  const refs = ref.sections.map(s=>sectionKind(s.label));
  const formDifferent = types.join("|") !== refs.join("|");
  const used = new Set<number>();
  const rows = ref.sections.map((s,i): SectionReview => {
    const kind = refs[i]; const matches = types.flatMap((x,j)=>x===kind?[j]:[]);
    const peers = refs.flatMap((x,j)=>x===kind?[j]:[]);
    // No guessing repeated occurrences when counts differ. Match by ordinal only
    // if the number of that kind agrees; count mismatch remains visible.
    const j = alignmentValid && matches.length === peers.length ? matches[peers.indexOf(i)] : undefined;
    const base = {refIndex:i,label:s.label,cue:s.cue,cueType:s.cueType};
    if (j === undefined) return {...base,masterLabel:null,masterId:null,masterChords:[],missingLabels:[],status:"unmapped",explanation:alignmentValid?"Section occurrence needs manual alignment; no automatic mapping.":"Arrangement changed. Needs recheck before attaching this cue to a section."};
    used.add(j);
    const m=main[j]; const chords=mainChords(m);
    const missingLabels = [...new Set((s.chordLabels??[]).map(normalizeChord).filter((x):x is string=>!!x).filter(x=>!chords.includes(x)))];
    const review = missingLabels.length>0 || (!!s.cue && s.cueType!=="bass");
    return {...base,masterLabel:m.label,masterId:m.id,masterChords:chords,missingLabels,status:review?"review":"mapped",explanation:missingLabels.length?"Reference symbols not found verbatim in this master section; check voicing, bass notes, repeats and transposition.":review?"Band/arrangement cue to review against the master.":"Section label mapped. Timing, harmony and repeats are not certified identical."};
  });
  return {formDifferent,rows,unmatchedMain:main.filter((_,i)=>!used.has(i)).map(s=>s.label)};
}
