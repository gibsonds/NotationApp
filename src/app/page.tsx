"use client";

import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useScoreStore } from "@/store/score-store";
import { v4 as uuidv4 } from "uuid";
import { saveSnapshot } from "@/lib/autosave";
import { playScore, stopPlayback, isPlaying } from "@/lib/playback";
import { loadPlaybackPrefs, savePlaybackPrefs, type PlaybackPrefs } from "@/lib/playback-prefs";
import PromptPanel from "@/components/PromptPanel";
import PropertiesPanel from "@/components/PropertiesPanel";
import MenuBar from "@/components/MenuBar";
import WriterHandoff from "@/components/WriterHandoff";
import MidiKeyboard from "@/components/MidiKeyboard";
import LyricEntryBar from "@/components/LyricEntryBar";
import NoteContextMenu from "@/components/NoteContextMenu";
import CommandPalette, { PaletteCommand } from "@/components/CommandPalette";
import InlineAIPrompt from "@/components/InlineAIPrompt";
import ChordChartView from "@/components/ChordChartView";
import BassPartReview from "@/components/BassPartReview";
import { alignmentFingerprint } from "@/lib/bass-part";
import AutosaveRecoveryDialog from "@/components/AutosaveRecoveryDialog";
import PasteLyricsModal from "@/components/PasteLyricsModal";
import RiffPeekHost from "@/components/RiffPeekHost";
import RiffEditorHost from "@/components/RiffEditorHost";
import MySongsModal from "@/components/MySongsModal";
import SongbookInviteFlow from "@/components/SongbookInviteFlow";
import ApiKeyModal from "@/components/ApiKeyModal";
import JoinSongbookModal from "@/components/JoinSongbookModal";
import PerformView from "@/components/PerformView";
import {OpenRehearsalManagerEvent,OpenStandaloneRehearsalEvent} from "@/lib/rehearsal-plan";
import RehearsalRecorder from "@/components/RehearsalRecorder";
import type { RehearsalMarker, RehearsalPerformControls } from "@/lib/rehearsal-recording";
import { rehearsalChartOwner, rehearsalChartTarget, subscribeRehearsalChartJump, type RehearsalChartDestination } from "@/lib/rehearsal-chart-jump";
import PersistFailureBanner from "@/components/PersistFailureBanner";
import FeedbackModal from "@/components/FeedbackModal";
import { CLOUD_ENABLED, getDeviceId, setDeviceId, cloudPutSong, syncSongbook, enqueueOffline } from "@/lib/song-cloud";
import { setSongs as writeLocalSongs, type SongBankEntry } from "@/lib/song-bank";
import ImportSongbookDialog, { type ImportSongbookPayload } from "@/components/ImportSongbookDialog";
import { autosaveToCloud, CloudSaveEvents } from "@/lib/cloud-autosave";
import { adoptMergedScore } from "@/lib/open-song-sync";
import { getSongs, restoreBankIfLost, updateSong } from "@/lib/song-bank";
import { songbookScopeIsCurrent } from "@/lib/songbook-storage";
import { AUTH_ENABLED, completeSignIn, getSnapshot as getAuthSnapshot, initAuth, subscribe as subscribeAuth } from "@/lib/auth";
import { matchesSongBrowserIntent, takeSongBrowserIntent, type SongBrowserIntent } from "@/lib/songbook-browser-intent";
import { clearPendingInvitation, readPendingInvitation } from "@/lib/pending-invitation";
import type { SongDTO } from "@/lib/song-cloud-types";
import type { Score } from "@/lib/schema";
import ConflictModal from "@/components/ConflictModal";
import AnnotationLayer from "@/components/AnnotationLayer";
import AnnotateToggle from "@/components/AnnotateToggle";
import AnnotationFilterBar from "@/components/AnnotationFilterBar";
import { cleanScoreOverflow } from "@/lib/score-cleanup";
import { installChartPrintTitle } from "@/lib/chart-print-title";
import DebugOverlay from "@/components/DebugOverlay";
import EditTraceDialog from "@/components/EditTraceDialog";
import { editTraceServerSnapshot, isEditTraceRecording, subscribeEditTrace } from "@/lib/edit-trace";
import { logEvent, scoreTypeOf, type ScoreType } from "@/lib/analytics";

// Dynamic import to prevent SSR for OSMD (uses browser APIs)
const ScoreRenderer = dynamic(() => import("@/components/ScoreRenderer"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center h-full text-gray-400 text-sm">
      Loading renderer...
    </div>
  ),
});

// Remove `?join=<id>` from the URL bar without a navigation. Used after the
// user resolves (or skips) the join-songbook prompt so a reload won't re-fire.
function stripJoinParam(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("join");
  window.history.replaceState({}, "", url.toString());
}

// Same, for the OAuth callback params (?code=&state=&error=) so a reload
// after sign-in doesn't re-fire the code exchange.
function stripOAuthParams(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("code");
  url.searchParams.delete("state");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  window.history.replaceState({}, "", url.toString());
}

export default function Home() {
  const { score, undo, redo, layout } = useScoreStore();
  const setScore = useScoreStore((s) => s.setScore);
  const resetStore = useScoreStore((s) => s.reset);
  const stepEntry = useScoreStore((s) => s.stepEntry);
  const setStepEntry = useScoreStore((s) => s.setStepEntry);
  const applyPatches = useScoreStore((s) => s.applyPatches);
  const copySelection = useScoreStore((s) => s.copySelection);
  const pasteAtSelection = useScoreStore((s) => s.pasteAtSelection);
  const addMessage = useScoreStore((s) => s.addMessage);
  const selection = useScoreStore((s) => s.selection);
  const setSelection = useScoreStore((s) => s.setSelection);
  const clipboard = useScoreStore((s) => s.clipboard);
  const [rehearsalMarker, setRehearsalMarker] = useState<RehearsalMarker | null>(null);
  const onRehearsalMarkerReady = useCallback((marker: RehearsalMarker | null) => {
    setRehearsalMarker(() => marker);
  }, []);
  const [rehearsalControls,setRehearsalControls]=useState<RehearsalPerformControls|null>(null);
  const [zoom, setZoom] = useState(1.0);
  const [bassReviewOpen, setBassReviewOpen] = useState(false);
  const [bassHighlight, setBassHighlight] = useState<{songId:string; sectionId:string; message:string; alignment:string; content:string; scope:string} | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playbackPrefs, setPlaybackPrefs] = useState<PlaybackPrefs>(() => loadPlaybackPrefs());
  useEffect(() => savePlaybackPrefs(playbackPrefs), [playbackPrefs]);
  const [playbackPos, setPlaybackPos] = useState<{ measure: number; beat: number } | null>(null);
  const [selectedNote, setSelectedNote] = useState<{ measure: number; beat: number; staffIndex: number; pitch: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; note: { measure: number; beat: number; pitch: string; staffIndex: number } } | null>(null);
  const [editingPosition, setEditingPosition] = useState(false);
  const [editMeasure, setEditMeasure] = useState("");
  const [editBeat, setEditBeat] = useState("");
  const [lyricMode, setLyricMode] = useState(false);
  const [lyricJumpKey, setLyricJumpKey] = useState(0);
  const [lyricHighlight, setLyricHighlight] = useState<{ measure: number; beat: number; staffIndex: number } | null>(null);
  const uiState = useScoreStore((s) => s.uiState);
  const setUIState = useScoreStore((s) => s.setUIState);
  const leftPanelOpen = uiState.sidebarOpen;
  const setLeftPanelOpen = useCallback((v: boolean | ((prev: boolean) => boolean)) => {
    setUIState({ sidebarOpen: typeof v === "function" ? v(uiState.sidebarOpen) : v });
  }, [setUIState, uiState.sidebarOpen]);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [autosaveDialogOpen, setAutosaveDialogOpen] = useState(false);
  const [pasteLyricsOpen, setPasteLyricsOpen] = useState(false);
  const [songLibrary, setSongLibrary] = useState<"songs"|"sets"|null>(null);
  const resumeSongBrowser = useRef<SongBrowserIntent | null | undefined>(undefined);
  const [inviteChecked, setInviteChecked] = useState(!AUTH_ENABLED);
  const [inviteToken, setInviteToken] = useState("");
  const [inviteAuthReady, setInviteAuthReady] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const inviteAuth = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getAuthSnapshot);
  const [rehearsalDestination,setRehearsalDestination]=useState<RehearsalChartDestination>();
  const rehearsalJumpCount=useRef(0);
  useEffect(()=>subscribeRehearsalChartJump(request=>{
    if (rehearsalChartOwner(request.bookId)!==request.owner) {
      return {ok:false,message:"That recording points to a chart in another songbook. Open that songbook, then try again."};
    }
    const store=useScoreStore.getState();
    const target=rehearsalChartTarget(request.chartId,getSongs(),{chartId:store.uiState.currentSongId,score:store.score});
    if (!target?.score.sections?.length) {
      return {ok:false,message:"That chart isn’t available in this songbook on this device."};
    }
    const section=target.score.sections.find(s=>s.id===request.sectionId);
    // No label/pixel fallback: open the whole chart if the recorded section
    // no longer exists. A label can repeat or change between versions.
    if (!target.alreadyOpen) store.setScore(target.score);
    store.setUIState({...(target.alreadyOpen ? {} : {currentSongId:target.id}),performMode:true,annotationMode:false,activeSetId:null});
    setRehearsalDestination({...request,chartId:target.id,sectionId:section?.id,sectionLabel:section?.label,nonce:++rehearsalJumpCount.current});
    return {ok:true};
  }),[]);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [editTraceOpen, setEditTraceOpen] = useState(false);
  const editTraceRecording = useSyncExternalStore(subscribeEditTrace, isEditTraceRecording, editTraceServerSnapshot);
  const [apiKeysOpen, setApiKeysOpen] = useState(false);
  const [joinCode, setJoinCode] = useState<string | null>(null);
  // Conflict-resolution state (#87). Populated when cloudAutosave fires the
  // notation-cloud-conflict event; cleared by the modal's resolution paths.
  const [conflict, setConflict] = useState<
    | { current: SongDTO; local: typeof score; songId: string }
    | null
  >(null);
  // Dev-only preview hook: visit `?previewConflict=1` to see the conflict
  // modal with sample data without coordinating a real 409 across two
  // devices. Branch in `process.env.NODE_ENV` is tree-shaken in the
  // production / static-export build, so this never ships to Pages.
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("previewConflict") !== "1") return;
    const sampleLocal: Score = {
      id: "preview",
      title: "Foggy Night",
      composer: "",
      tempo: 96,
      timeSignature: "4/4",
      keySignature: "C",
      measures: 8,
      anacrusis: false,
      staves: [],
      chordSymbols: [],
      rehearsalMarks: [],
      repeats: [],
      measureChanges: [],
      sections: [
        { id: "intro", label: "Intro", lines: [{ chords: "| Am | F | C | G |", lyrics: "" }] },
        { id: "v1", label: "Verse 1", lines: [
          { chords: "| Am | F |", lyrics: "way back then when we were young" },
          { chords: "| C | G |", lyrics: "I HEARD the foggy night" },
        ] },
        { id: "bridge", label: "Bridge", lines: [{ chords: "| Dm | E7 |", lyrics: "this section only exists in YOUR version" }] },
      ],
      form: [],
      metadata: {},
      annotations: [],
    };
    const sampleCurrent: SongDTO = {
      id: "preview",
      title: "Foggy Night",
      savedAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
      version: "their-version",
      folder: undefined,
      score: {
        ...sampleLocal,
        sections: [
          { id: "intro", label: "Intro", lines: [{ chords: "| Am | F | C | G |", lyrics: "" }] },
          { id: "v1", label: "Verse 1", lines: [
            { chords: "| Am | F |", lyrics: "way back then when we were young" },
            { chords: "| C | G |", lyrics: "i felt the foggy night" }, // line 1 differs
          ] },
          { id: "outro", label: "Outro", lines: [{ chords: "| C |", lyrics: "this section only exists in THEIR version" }] },
        ],
      },
    };
    setConflict({ current: sampleCurrent, local: sampleLocal, songId: "preview" });
  }, []);
  const [inlineAI, setInlineAI] = useState<{ note: { measure: number; beat: number; pitch: string; staffIndex: number }; position: { x: number; y: number } } | null>(null);
  const printFnRef = useRef<(() => Promise<void>) | null>(null);
  // Force-pushes every local song to cloud without expectedVersion.
  // Recovery action for the case where another device wiped the cloud
  // copy (e.g. accidental Delete-all-in-folder) and the local songs
  // on THIS device are the last surviving copies. Lives on File menu
  // so the user can run it WITHOUT first opening My Songs — which
  // would trigger runSync and tombstone-drop the local entries
  // before the recovery has a chance.
  const handleForcePushCloud = useCallback(async () => {
    if (!CLOUD_ENABLED) {
      window.alert("Cloud sync isn't enabled in this build.");
      return;
    }
    const songs = getSongs();
    if (songs.length === 0) {
      window.alert("No local songs to push.");
      return;
    }
    const ok = window.confirm(
      `Push all ${songs.length} song${songs.length === 1 ? "" : "s"} from this device to the cloud?\n\n` +
        `This overwrites whatever the cloud has — use it if another device deleted songs you still want.\n\n` +
        `Tip: open My Songs AFTER this finishes; opening it first would sync and could lose songs.`,
    );
    if (!ok) return;
    let pushed = 0;
    let failed = 0;
    for (const entry of songs) {
      try {
        const dto = await cloudPutSong({
          id: entry.id,
          title: entry.title,
          score: entry.score,
          savedAt: entry.savedAt,
          folder: entry.folder ?? null,
          // No expectedVersion — force overwrite. The cloud row may
          // have been deleted entirely; expectedVersion would 409 if
          // we passed the stale cloudVersion.
        });
        updateSong(entry.id, { cloudVersion: dto.version });
        pushed++;
      } catch (err) {
        failed++;
        console.warn("[force-push] failed for", entry.title, err);
      }
    }
    window.alert(
      `Pushed ${pushed} song${pushed === 1 ? "" : "s"} to cloud.${failed > 0 ? `\n${failed} failed (see console).` : ""}\n\nOther devices can now sync to pick them back up.`,
    );
  }, []);

  // Import flow: file → parse → preview modal (Fork / Replace).
  const songbookInputRef = useRef<HTMLInputElement | null>(null);
  const [importPayload, setImportPayload] = useState<ImportSongbookPayload | null>(null);

  const handleImportSongbookClick = useCallback(() => {
    songbookInputRef.current?.click();
  }, []);

  const handleSongbookFileSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      // Accept either { songs: [...] } (full export shape) or a bare
      // array of song entries. Keeps the format forgiving.
      const songs: SongBankEntry[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.songs)
          ? parsed.songs
          : [];
      if (songs.length === 0) {
        window.alert("That file didn't contain any songs. Expected a JSON export from File → Export all songs.");
        return;
      }
      // Light sanity check on the first entry's shape.
      const sample = songs[0];
      if (!sample || typeof sample.id !== "string" || typeof sample.title !== "string" || !sample.score) {
        window.alert("That file doesn't look like a NotationApp songbook export. Expected entries with id / title / score fields.");
        return;
      }
      setImportPayload({
        fileName: file.name,
        songs,
        exportedAt: typeof parsed?.exportedAt === "string" ? parsed.exportedAt : undefined,
        sourceDeviceId: typeof parsed?.deviceId === "string" ? parsed.deviceId : undefined,
      });
    } catch (err) {
      console.warn("[import-songbook] parse failed", err);
      window.alert(`Couldn't read that file as JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const doImportSongs = useCallback(async (mode: "fork" | "replace", songs: SongBankEntry[]) => {
    writeLocalSongs(songs);
    if (mode === "fork" && CLOUD_ENABLED) {
      // Fresh deviceId = fresh cloud partition. No songs land in the
      // shared songbook on next sync; this device pushes up to its
      // own brand-new bucket.
      const fresh = (typeof crypto !== "undefined" && "randomUUID" in crypto)
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(36).slice(2, 10)}`;
      setDeviceId(fresh);
    }
    setImportPayload(null);
    if (CLOUD_ENABLED) {
      // Kick a sync so the cloud partition (fresh for fork, existing
      // for replace) gets the imported songs pushed up.
      try { await syncSongbook(); } catch { /* best-effort */ }
    }
    // Reload so every component re-reads localStorage state (deviceId,
    // songs) from scratch — simpler than threading the change through
    // every subscriber.
    location.reload();
  }, []);

  // Bulk export: every local song as a single JSON file. Safety net
  // before any destructive cloud operation. Filename includes a
  // timestamp so multiple exports don't overwrite each other in the
  // user's Downloads folder.
  const handleExportAllSongs = useCallback(() => {
    const songs = getSongs();
    if (songs.length === 0) {
      window.alert("No local songs to export.");
      return;
    }
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: CLOUD_ENABLED ? getDeviceId() : null,
      songCount: songs.length,
      songs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.href = url;
    a.download = `notation-app-all-songs-${ts}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, []);

  // Recovery: wipe localStorage's song list and re-pull everything
  // from cloud. Used after a sync went bad on THIS device and you
  // want the cloud state as the source of truth. Pairs with the
  // force-push action — that one runs on the device with the good
  // local state, this one runs on the device that needs to mirror
  // cloud.
  const handleResetAndPullFromCloud = useCallback(async () => {
    if (!CLOUD_ENABLED) {
      window.alert("Cloud sync isn't enabled in this build.");
      return;
    }
    const local = getSongs();
    const ok = window.confirm(
      `Wipe this device's local song list (${local.length} song${local.length === 1 ? "" : "s"}) and re-pull from cloud?\n\n` +
        `Use this only if cloud has the data you want and this device's local copy is stale or wrong. Sets stay untouched (they're local-only).\n\n` +
        `If you're not sure, run File → Export all songs first as a backup.`,
    );
    if (!ok) return;
    writeLocalSongs([]);
    try {
      const merged = await syncSongbook();
      window.alert(
        `Pulled ${merged.length} song${merged.length === 1 ? "" : "s"} from cloud. Open My Songs to see them.`,
      );
    } catch (err) {
      console.warn("[reset-and-pull] sync failed", err);
      window.alert(
        "Cloud pull failed. Local songs were wiped — restore from the JSON backup if needed (File → Import is not yet wired; paste into localStorage's notation-app-songs key as a temporary workaround).",
      );
    }
  }, []);

  const chartPrintTitle = useRef<ReturnType<typeof installChartPrintTitle> | null>(null);
  useEffect(() => {
    const controller = installChartPrintTitle(window, () => {
      const currentScore = useScoreStore.getState().score;
      return currentScore?.sections.length ? currentScore.title : undefined;
    });
    chartPrintTitle.current = controller;
    return () => {
      chartPrintTitle.current = null;
      controller.dispose();
    };
  }, []);

  const handlePrint = useCallback(() => {
    const isChordChart = !!score?.sections.length;
    if (!isChordChart && printFnRef.current) {
      printFnRef.current();
      return;
    }
    // Print CSS suppresses browser headers independently of the job title.
    if (chartPrintTitle.current) chartPrintTitle.current.print();
    else window.print();
  }, [score]);

  const [loopEnabled, setLoopEnabled] = useState(false);
  // Tracks whether the user explicitly stopped playback during a loop,
  // so the loop body can break out instead of re-firing playScore.
  const stopRequestedRef = useRef(false);

  // Transport: shared play/stop logic so the bottom-bar button and the
  // spacebar shortcut hit the same path. When loopEnabled is on,
  // playScore is re-fired when it returns naturally — stopping requires
  // an explicit Stop click or spacebar.
  const togglePlayPause = useCallback(async () => {
    if (!score) return;
    if (playing) {
      stopRequestedRef.current = true;
      stopPlayback();
      setPlaying(false);
      setPlaybackPos(null);
      return;
    }
    stopRequestedRef.current = false;
    setPlaying(true);
    do {
      await playScore(
        score,
        selection,
        (m, b) => {
          if (m === 0) { setPlaybackPos(null); return; }
          setPlaybackPos({ measure: m, beat: b });
        },
        {
          countInBars: playbackPrefs.countInBars,
          metronome: playbackPrefs.metronome,
        },
      );
    } while (loopEnabled && !stopRequestedRef.current);
    setPlaying(false);
    setPlaybackPos(null);
  }, [score, selection, playing, loopEnabled, playbackPrefs]);

  // Rewind: stop any in-flight playback and put the cursor at the very
  // start of the first staff/voice. Useful as a "back to top" action
  // distinct from Stop (which leaves the cursor at the interrupt point).
  const rewindToStart = useCallback(() => {
    if (!score) return;
    if (playing) {
      stopPlayback();
      setPlaying(false);
    }
    setPlaybackPos(null);
    const firstStaff = score.staves[0];
    const firstVoice = firstStaff?.voices[0];
    if (firstStaff && firstVoice) {
      setStepEntry({
        active: true,
        staffId: firstStaff.id,
        voiceId: firstVoice.id,
        measure: 1,
        beat: 1,
      });
    }
  }, [score, playing, setStepEntry]);

  // Spacebar play/stop. Skipped when focus is in a text/contenteditable
  // so typing space in the chord input or lyric editor still works.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " && e.code !== "Space") return;
      const t = e.target;
      const isText =
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        (t instanceof HTMLElement && t.isContentEditable);
      if (isText) return;
      // Don't fire while a modifier is held — those combinations are
      // reserved for shortcuts like Cmd+Space (Spotlight) etc.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      void togglePlayPause();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlayPause]);

  // Compute cursor position from stepEntry
  const cursorPosition = stepEntry ? {
    measure: stepEntry.measure,
    beat: stepEntry.beat,
    staffIndex: score?.staves.findIndex(s => s.id === stepEntry.staffId) ?? 0,
  } : null;

  // Handle score click — now receives precise pitch when a note was clicked
  const handleScoreClick = useCallback((info: {
    measure: number; beat: number; staffIndex: number;
    pitch?: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean;
    isRightClick?: boolean; clientX?: number; clientY?: number;
  }) => {
    if (!score) return;
    const staffIdx = info.staffIndex;
    const staff = score.staves[staffIdx];
    if (!staff) return;
    const voice = (stepEntry ? staff.voices.find(v => v.id === stepEntry.voiceId) : null) || staff.voices[0];
    if (!voice) return;

    // Close context menu on any click
    setContextMenu(null);

    // Right-click on a note → context menu
    if (info.isRightClick && info.pitch && info.clientX != null && info.clientY != null) {
      setSelectedNote({ measure: info.measure, beat: info.beat, staffIndex: staffIdx, pitch: info.pitch });
      setStepEntry({ active: true, staffId: staff.id, voiceId: voice.id, measure: info.measure, beat: info.beat });
      setContextMenu({
        x: info.clientX,
        y: info.clientY,
        note: { measure: info.measure, beat: info.beat, pitch: info.pitch, staffIndex: staffIdx },
      });
      return;
    }

    // Shift+click: extend selection range
    if (info.shiftKey) {
      if (info.pitch) {
        // Shift+click on a note — beat-level range selection
        const anchor = selectedNote
          ? { measure: selectedNote.measure, beat: selectedNote.beat }
          : stepEntry
            ? { measure: stepEntry.measure, beat: stepEntry.beat }
            : { measure: info.measure, beat: info.beat };

        const startM = Math.min(anchor.measure, info.measure);
        const endM = Math.max(anchor.measure, info.measure);
        const startB = anchor.measure < info.measure ? anchor.beat
          : anchor.measure > info.measure ? info.beat
          : Math.min(anchor.beat, info.beat);
        const endB = anchor.measure < info.measure ? info.beat
          : anchor.measure > info.measure ? anchor.beat
          : Math.max(anchor.beat, info.beat);

        setSelection({
          startMeasure: startM,
          endMeasure: endM,
          startBeat: Math.round(startB * 100) / 100,
          endBeat: Math.round(endB * 100) / 100,
        });
      } else {
        // Shift+click on empty space — measure-level range selection
        const anchorM = selection?.startMeasure ?? stepEntry?.measure ?? info.measure;
        const start = Math.min(anchorM, info.measure);
        const end = Math.max(anchorM, info.measure);
        setSelection({ startMeasure: start, endMeasure: end, staffIds: selection?.staffIds });
      }
      return;
    }

    // Normal click on a note — select it precisely
    if (info.pitch) {
      setSelectedNote({ measure: info.measure, beat: info.beat, staffIndex: staffIdx, pitch: info.pitch });
      setSelection(null);
      setStepEntry({ active: true, staffId: staff.id, voiceId: voice.id, measure: info.measure, beat: info.beat });
      if (lyricMode) setLyricJumpKey(k => k + 1);
      return;
    }

    // Normal click on empty space — select the measure (for LLM/range operations)
    setSelectedNote(null);
    if (info.metaKey || info.ctrlKey) {
      // Cmd/Ctrl+click on empty space: toggle staff in/out of selection
      if (selection) {
        const allStaffIds = score.staves.map(s => s.id);
        const current = selection.staffIds || allStaffIds;
        const clickedStaffId = staff.id;
        const updated = current.includes(clickedStaffId)
          ? current.filter(id => id !== clickedStaffId)
          : [...current, clickedStaffId];
        if (updated.length === 0) {
          setSelection(null);
        } else {
          setSelection({
            ...selection,
            staffIds: updated.length === allStaffIds.length ? undefined : updated,
          });
        }
      }
    } else {
      // Plain click on empty space: select just this measure
      setSelection({
        startMeasure: info.measure,
        endMeasure: info.measure,
      });
    }
    setStepEntry({
      active: true,
      staffId: staff.id,
      voiceId: voice.id,
      measure: info.measure,
      beat: Math.max(1, info.beat),
    });
  }, [stepEntry, score, setStepEntry, selectedNote, selection, setSelection, lyricMode]);

  // ── Autosave ──────────────────────────────────────────────────────────
  // Persist a timestamped snapshot of the score to IndexedDB shortly after
  // activity settles. Independent of the localStorage persist — IndexedDB
  // has way more headroom and we keep up to MAX_SNAPSHOTS (50) recovery
  // points. File menu has a "Recover from Auto-save..." command.
  //
  // Debounce was 30s but that meant a continuously-edited score never got
  // a snapshot until the user paused — exactly the case where data was
  // recently lost. 5s gives near-real-time recovery without thrashing IDB.
  useEffect(() => {
    if (!score) return;
    const id = setTimeout(() => {
      saveSnapshot(score).catch((err) => {
        console.warn("[autosave] snapshot failed:", err);
      });
    }, 5_000);
    return () => clearTimeout(id);
  }, [score]);

  // Mac-native zoom shortcuts: Cmd+/-/0 keyboard, Cmd+scroll wheel and
  // trackpad pinch. Skipped in perform mode — there the user has the
  // floating font/leading buttons, and the global zoom shortcut would
  // block the browser's own page zoom (which the user often wants in
  // perform mode to scale the whole UI for far-away viewing).
  const inPerformMode = uiState.performMode;
  useEffect(() => {
    if (inPerformMode) return;

    const isTextTarget = (t: EventTarget | null) =>
      t instanceof HTMLInputElement ||
      t instanceof HTMLTextAreaElement ||
      (t instanceof HTMLElement && t.isContentEditable);

    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isTextTarget(e.target)) return;
      // "=" key with Shift gives "+" — both should zoom in.
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setZoom(z => Math.min(2, +(z + 0.1).toFixed(2)));
      } else if (e.key === "-") {
        e.preventDefault();
        setZoom(z => Math.max(0.5, +(z - 0.1).toFixed(2)));
      } else if (e.key === "0") {
        e.preventDefault();
        setZoom(1.0);
      }
    };

    const onWheel = (e: WheelEvent) => {
      // ctrlKey covers both Mac Cmd+scroll (Chrome/Safari maps Cmd+wheel
      // to ctrlKey on the event) and trackpad pinch gestures, which the
      // browser also surfaces as wheel events with ctrlKey=true.
      if (!e.ctrlKey && !e.metaKey) return;
      if (isTextTarget(e.target)) return;
      e.preventDefault();
      // deltaY negative = scroll up = zoom in. Smaller step for pinch
      // gestures (which fire many small events).
      const step = Math.abs(e.deltaY) > 30 ? 0.1 : 0.03;
      setZoom(z => {
        const next = e.deltaY < 0 ? z + step : z - step;
        return Math.max(0.5, Math.min(2, +next.toFixed(2)));
      });
    };

    window.addEventListener("keydown", onKey);
    // Wheel must be non-passive to call preventDefault.
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
    };
  }, [inPerformMode]);

  // Cloud autosave — push the loaded song to DynamoDB after edits settle
  // so an unsaved-since-load session can't lose work. Only fires when
  // there's a known song id (i.e. the score came from My Songs or has
  // been saved at least once); brand-new unnamed scores still need an
  // explicit Save Song. 8s debounce is slightly longer than the IndexedDB
  // autosave to avoid hammering the cloud during rapid edits.
  const currentSongId = uiState.currentSongId;
  useEffect(() => {
    if (!score || !currentSongId || !CLOUD_ENABLED) return;
    const id = setTimeout(() => {
      autosaveToCloud(currentSongId, score);
    }, 8_000);
    return () => clearTimeout(id);
  }, [score, currentSongId]);

  // Analytics: detect notation↔chord-chart type switches and log them.
  // We diff against the previous render's type so we only fire when the
  // category actually changes (not on every score edit). The very first
  // assignment (none → notation/chord-chart) is also a switch.
  const prevScoreTypeRef = useRef<ScoreType>("none");
  useEffect(() => {
    const next = scoreTypeOf(score);
    const prev = prevScoreTypeRef.current;
    if (next !== prev) {
      if (prev !== "none" && next !== "none") {
        logEvent({ event: "score_type_switch", name: `${prev}->${next}` });
      }
      prevScoreTypeRef.current = next;
    }
  }, [score]);

  // Inject a `@page { size: ... }` rule so the browser print dialog
  // defaults to the layout's chosen paper size (Letter / A4 / Legal /
  // Tabloid). Without this the print dialog uses the OS default and the
  // user has to change it manually every time. Runs as an effect so it
  // re-applies whenever the page size pref changes.
  useEffect(() => {
    const pageSize = layout?.pageSize ?? "letter";
    const cssSize = pageSize === "a4"
      ? "A4"
      : pageSize === "legal"
        ? "legal"
        : pageSize === "tabloid"
          ? "ledger"
          : "letter";
    let el = document.getElementById("notation-page-size") as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement("style");
      el.id = "notation-page-size";
      document.head.appendChild(el);
    }
    el.textContent = `@media print { @page { size: ${cssSize}; } }`;
    return () => {
      // Don't remove on unmount — the page is the app root, this only
      // unmounts on full teardown. Leaving the rule in place is harmless.
    };
  }, [layout?.pageSize]);

  // Cloud conflict listener (#87). cloudAutosave dispatches this event
  // when a 409 comes back from the server; we capture the payload and
  // open the conflict modal. Resolution paths in the modal handlers
  // (keep-mine forces a write w/o expectedVersion; discard-mine swaps
  // the open score for the cloud version).
  useEffect(() => {
    if (!CLOUD_ENABLED) return;
    const onConflict = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        current: SongDTO;
        local: typeof score;
        songId: string;
      } | undefined;
      if (detail) setConflict(detail);
    };
    const onMerged = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        score: typeof score;
        songId: string;
        stats: { sectionsAdded: number; linesChanged: number; annotationsAdded: number };
      } | undefined;
      if (!detail || !detail.score) return;
      // Adopt the merged score so the editor shows the other device's
      // contributions immediately. Without this the user keeps editing
      // off a stale local score and re-collisions until reload.
      //
      // Only if that song is still the open one: the autosave that
      // produced this merge started up to 8s earlier, and the user may
      // have loaded another song since. The merge is already in the
      // songbook entry; putting it on screen here would replace the song
      // they just opened.
      if (!adoptMergedScore(detail.songId, detail.score)) return;
      const parts: string[] = [];
      if (detail.stats.linesChanged) parts.push(`${detail.stats.linesChanged} line${detail.stats.linesChanged === 1 ? "" : "s"}`);
      if (detail.stats.sectionsAdded) parts.push(`${detail.stats.sectionsAdded} section${detail.stats.sectionsAdded === 1 ? "" : "s"}`);
      if (detail.stats.annotationsAdded) parts.push(`${detail.stats.annotationsAdded} annotation${detail.stats.annotationsAdded === 1 ? "" : "s"}`);
      const summary = parts.length ? ` (${parts.join(", ")})` : "";
      addMessage({
        id: crypto.randomUUID(),
        role: "assistant",
        content: `Merged changes from another device${summary}.`,
        timestamp: Date.now(),
      });
    };
    window.addEventListener(CloudSaveEvents.Conflict, onConflict);
    window.addEventListener(CloudSaveEvents.Merged, onMerged);
    return () => {
      window.removeEventListener(CloudSaveEvents.Conflict, onConflict);
      window.removeEventListener(CloudSaveEvents.Merged, onMerged);
    };
  }, [addMessage]);

  // Startup safety net: if the localStorage song bank was wiped/evicted
  // but the IndexedDB mirror still has songs, restore it and say so.
  useEffect(() => {
    restoreBankIfLost()
      .then((n) => {
        if (n > 0) {
          addMessage({
            id: uuidv4(),
            role: "assistant",
            content: `Your local song list was empty but a backup copy was found on this device — restored ${n} song${n === 1 ? "" : "s"} to My Songs.`,
            timestamp: Date.now(),
          });
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!AUTH_ENABLED) return;
    const onStorage = (event: StorageEvent) => {
      if ((event.key === null || event.key === "notation-app-auth" || event.key === "notation-app-active-songbook") && !songbookScopeIsCurrent()) {
        window.location.reload();
      }
    };
    window.addEventListener("storage", onStorage);
    setInviteToken(readPendingInvitation());
    setInviteChecked(true);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // OAuth42 sign-in callback (?code=&state=) and session rehydration.
  // Inert on the legacy build (AUTH_ENABLED=false there).
  useEffect(() => {
    if (!AUTH_ENABLED) return;
    if (resumeSongBrowser.current === undefined) resumeSongBrowser.current = takeSongBrowserIntent();
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const authError = params.get("error");
    stripOAuthParams();
    if (authError) {
      addMessage({
        id: uuidv4(),
        role: "assistant",
        content: "Sign-in was not completed. Please try again.",
        timestamp: Date.now(),
      });
    }
    if (code && state) {
      completeSignIn(code, state)
        .then((ok) => {
          if (ok) window.location.reload();
          else {
            setInviteError("Sign-in wasn’t completed. Please try again.");
            setInviteAuthReady(true);
          }
        })
        .catch(() => {
          setInviteError("Sign-in wasn’t completed. Please try again.");
          setInviteAuthReady(true);
        });
      return;
    }
    let cancelled = false;
    void initAuth().then(() => {
      if (cancelled) return;
      const pending = resumeSongBrowser.current ?? null;
      resumeSongBrowser.current = null;
      const current = getAuthSnapshot();
      if (!authError && !readPendingInvitation() && current.status === "signed-in" && songbookScopeIsCurrent() &&
        matchesSongBrowserIntent(pending, current.verifiedAccount?.sub ?? null, current.activeSongbookId)) {
        setSongLibrary("songs");
      }
    }).catch(() => {
      if (cancelled) return;
      resumeSongBrowser.current = null;
      setInviteError("Couldn’t check your sign-in. Please try again.");
    }).finally(() => { if (!cancelled) setInviteAuthReady(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Songbook share-link: visiting `?join=<deviceId>` prompts to take over
  // that device's songbook. The param is stripped after the user decides
  // (Join or Cancel) so a refresh doesn't re-prompt.
  useEffect(() => {
    if (!CLOUD_ENABLED) return;
    const params = new URLSearchParams(window.location.search);
    const join = params.get("join");
    if (!join) return;
    if (join === getDeviceId()) {
      stripJoinParam();
      return;
    }
    setJoinCode(join);
  }, []);

  // Best-effort snapshot on tab close / refresh. IndexedDB writes started
  // here may not complete before unload, but in practice they often do for
  // small payloads; cheaper than nothing for crash recovery.
  useEffect(() => {
    if (!score) return;
    const handler = () => {
      saveSnapshot(score).catch(() => {});
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [score]);

  // Arrow keys to move cursor + Delete to remove selected note
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      // Undo/Redo
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "y") {
        e.preventDefault();
        redo();
        return;
      }

      // Command palette
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen(p => !p);
        return;
      }

      // Toggle sidebar
      if ((e.metaKey || e.ctrlKey) && e.key === "b" && !e.shiftKey) {
        e.preventDefault();
        setLeftPanelOpen(p => !p);
        return;
      }

      // Select All
      if ((e.metaKey || e.ctrlKey) && e.key === "a") {
        e.preventDefault();
        if (score) {
          setSelection({ startMeasure: 1, endMeasure: score.measures });
          setSelectedNote(null);
        }
        return;
      }

      // Copy/Paste
      if ((e.metaKey || e.ctrlKey) && e.key === "c") {
        // Only intercept if no text is selected (allow normal text copy)
        const textSelected = window.getSelection()?.toString();
        if (!textSelected) {
          e.preventDefault();
          const msg = copySelection();
          if (msg) addMessage({ id: crypto.randomUUID(), role: "assistant", content: msg, timestamp: Date.now() });
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "v") {
        const textSelected = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (!textSelected) {
          e.preventDefault();
          const msg = pasteAtSelection();
          if (msg) addMessage({ id: crypto.randomUUID(), role: "assistant", content: msg, timestamp: Date.now() });
        }
        return;
      }

      if (!stepEntry || !score) return;

      const [beatsStr, beatTypeStr] = score.timeSignature.split("/").map(Number);
      const beatsPerMeasure = beatsStr * (4 / beatTypeStr);

      // Arrow Right — advance cursor. Snaps to whole beats; shift = half-beat.
      if (e.key === "ArrowRight") {
        e.preventDefault();
        let { measure, beat } = stepEntry;
        if (e.shiftKey) {
          beat = Math.floor(beat * 2 + 1) / 2; // next half-beat
        } else {
          beat = Math.floor(beat) + 1; // next whole beat
        }
        if (beat >= beatsPerMeasure + 1 - 0.001) {
          beat = 1;
          measure++;
          if (measure > score.measures) { measure = score.measures; beat = beatsPerMeasure; }
        }
        setStepEntry({ ...stepEntry, measure, beat: Math.round(beat * 1000) / 1000 });
        setSelectedNote(null);
        return;
      }

      // Arrow Left — move cursor back. Snaps to whole beats; shift = half-beat.
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        let { measure, beat } = stepEntry;
        if (e.shiftKey) {
          beat = Math.ceil(beat * 2 - 1) / 2; // prev half-beat
        } else {
          beat = Math.ceil(beat) - 1; // prev whole beat
        }
        if (beat < 1) {
          if (measure > 1) {
            measure--;
            beat = beatsPerMeasure;
          } else {
            beat = 1;
          }
        }
        setStepEntry({ ...stepEntry, measure, beat: Math.round(beat * 1000) / 1000 });
        setSelectedNote(null);
        return;
      }

      // Arrow Up / Down — move between staves
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (score.staves.length <= 1) return;
        e.preventDefault();
        const curIdx = score.staves.findIndex(s => s.id === stepEntry.staffId);
        const newIdx = e.key === "ArrowUp"
          ? Math.max(0, curIdx - 1)
          : Math.min(score.staves.length - 1, curIdx + 1);
        if (newIdx !== curIdx) {
          const newStaff = score.staves[newIdx];
          setStepEntry({
            ...stepEntry,
            staffId: newStaff.id,
            voiceId: newStaff.voices[0]?.id || stepEntry.voiceId,
          });
        }
        return;
      }

      // L key — toggle lyric entry mode
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        if (lyricMode) {
          setLyricMode(false);
          setLyricHighlight(null);
        } else {
          applyPatches([{
            op: "update_staff" as const,
            staffId: stepEntry.staffId,
            lyricsMode: "attached" as const,
          }]);
          setLyricMode(true);
        }
        return;
      }

      // Escape — clear selection
      if (e.key === "Escape") {
        if (selection) {
          e.preventDefault();
          setSelection(null);
          return;
        }
        if (selectedNote) {
          e.preventDefault();
          setSelectedNote(null);
          return;
        }
      }

      // Delete selected note (only when a note is explicitly selected, not during general step-entry)
      if (e.key === "Delete" && selectedNote && !e.shiftKey) {
        e.preventDefault();
        applyPatches([{
          op: "remove_note",
          staffId: stepEntry.staffId,
          voiceId: stepEntry.voiceId,
          measure: selectedNote.measure,
          beat: selectedNote.beat,
          pitch: selectedNote.pitch,
        }]);
        setSelectedNote(null);
        return;
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [stepEntry, score, selectedNote, selection, undo, redo, setStepEntry, setSelection, applyPatches, copySelection, pasteAtSelection, addMessage, lyricMode, setLyricMode]);

  // Command palette commands
  const paletteCommands: PaletteCommand[] = useMemo(() => [
    { id: "edit.undo", label: "Undo", category: "Edit", shortcut: "Cmd+Z", action: undo, enabled: true },
    { id: "edit.redo", label: "Redo", category: "Edit", shortcut: "Cmd+Shift+Z", action: redo, enabled: true },
    { id: "edit.copy", label: "Copy Selection", category: "Edit", shortcut: "Cmd+C", action: () => copySelection(), enabled: !!selection },
    { id: "edit.paste", label: "Paste", category: "Edit", shortcut: "Cmd+V", action: () => pasteAtSelection(), enabled: !!selection },
    { id: "edit.selectAll", label: "Select All", category: "Edit", shortcut: "Cmd+A", action: () => { if (score) setSelection({ startMeasure: 1, endMeasure: score.measures }); }, enabled: !!score },
    { id: "edit.clearSelection", label: "Clear Selection", category: "Edit", shortcut: "Esc", action: () => setSelection(null), enabled: !!selection },
    { id: "view.toggleSidebar", label: "Toggle Sidebar", category: "View", shortcut: "Cmd+B", action: () => setLeftPanelOpen(p => !p) },
    { id: "view.zoomIn", label: "Zoom In", category: "View", action: () => setZoom(z => Math.min(2, z + 0.1)) },
    { id: "view.zoomOut", label: "Zoom Out", category: "View", action: () => setZoom(z => Math.max(0.5, z - 0.1)) },
    { id: "view.resetZoom", label: "Reset Zoom", category: "View", action: () => setZoom(1.0) },
    { id: "tools.lyricMode", label: lyricMode ? "Exit Lyric Mode" : "Enter Lyric Mode", category: "Tools", shortcut: "L", action: () => {
      if (lyricMode) { setLyricMode(false); setLyricHighlight(null); }
      else if (stepEntry) {
        applyPatches([{ op: "update_staff" as const, staffId: stepEntry.staffId, lyricsMode: "attached" as const }]);
        setLyricMode(true);
      }
    }, enabled: !!stepEntry || lyricMode },
    { id: "tools.cleanOverflow", label: selection ? `Clean Overflow Notes in Measures ${selection.startMeasure}-${selection.endMeasure}` : "Clean Overflow Notes (whole score)", category: "Tools", action: () => {
      if (!score) return;
      const target = selection ? Array.from({ length: selection.endMeasure - selection.startMeasure + 1 }, (_, i) => selection.startMeasure + i) : undefined;
      const { patches, removed } = cleanScoreOverflow(score, target);
      if (patches.length === 0) {
        addMessage({ id: `cleanup-${Date.now()}`, timestamp: Date.now(), role: "assistant", content: "No overflow detected — score is clean." });
        return;
      }
      applyPatches(patches);
      const lines = removed.map(r => `  • ${r.staffName} M${r.measure}: ${r.pitch}@B${r.beat} ${r.duration}${r.dots ? "." + r.dots : ""} — ${r.reason}`).join("\n");
      addMessage({ id: `cleanup-${Date.now()}`, timestamp: Date.now(), role: "assistant", content: `Removed ${removed.length} overflow note${removed.length === 1 ? "" : "s"}:\n${lines}\n\nThis is undoable (Cmd+Z).` });
    }, enabled: !!score },
    { id: "navigate.cursorRight", label: "Cursor Right", category: "Navigate", shortcut: "\u2192", action: () => {
      if (!stepEntry || !score) return;
      const [num, den] = score.timeSignature.split("/").map(Number);
      const bpm = num * (4 / den);
      let { measure, beat } = stepEntry;
      beat = Math.floor(beat) + 1;
      if (beat >= bpm + 1 - 0.001) { beat = 1; measure = Math.min(measure + 1, score.measures); }
      setStepEntry({ ...stepEntry, measure, beat: Math.round(beat * 1000) / 1000 });
    }, enabled: !!stepEntry },
    { id: "navigate.cursorLeft", label: "Cursor Left", category: "Navigate", shortcut: "\u2190", action: () => {
      if (!stepEntry || !score) return;
      const [num, den] = score.timeSignature.split("/").map(Number);
      const bpm = num * (4 / den);
      let { measure, beat } = stepEntry;
      beat = Math.ceil(beat) - 1;
      if (beat < 1) { if (measure > 1) { measure--; beat = bpm; } else beat = 1; }
      setStepEntry({ ...stepEntry, measure, beat: Math.round(beat * 1000) / 1000 });
    }, enabled: !!stepEntry },
  ], [score, selection, stepEntry, lyricMode, undo, redo, copySelection, pasteAtSelection, setSelection, setStepEntry, applyPatches, addMessage]);

  function leaveInvitation() {
    clearPendingInvitation();
    setInviteToken("");
    setInviteError("");
  }

  if (!inviteChecked) return <main className="min-h-dvh bg-[#f3f5fb]" aria-label="Loading Charts" aria-busy />;
  if (inviteToken) return <SongbookInviteFlow token={inviteToken} ready={inviteAuthReady}
    signedIn={inviteAuth.status === "signed-in"} authError={inviteError} onLeave={leaveInvitation} onOpenBook={() => setSongLibrary("songs")} />;

  return (
    <div className="flex flex-col h-screen bg-[#f8f9fa] print-full">
      <PersistFailureBanner />
      <div className="print-hide">
        <MenuBar
          zoom={zoom}
          onZoomChange={setZoom}
          onPrint={handlePrint}
          onToggleSidebar={() => setLeftPanelOpen(p => !p)}
          sidebarOpen={leftPanelOpen}
          onOpenAutosave={() => setAutosaveDialogOpen(true)}
          onForcePushCloud={handleForcePushCloud}
          onExportAllSongs={handleExportAllSongs}
          onResetAndPullFromCloud={handleResetAndPullFromCloud}
          onImportSongbook={handleImportSongbookClick}
          onPasteLyrics={() => setPasteLyricsOpen(true)}
          onMySongs={() => setSongLibrary("songs")}
          onSets={() => setSongLibrary("sets")}
          onRehearsal={!AUTH_ENABLED||inviteAuth.status==="signed-in"&&!!inviteAuth.verifiedAccount&&!!inviteAuth.activeSongbookId
            ?()=>window.dispatchEvent(new Event(OpenStandaloneRehearsalEvent)):undefined}
          onManageRehearsals={!AUTH_ENABLED||inviteAuth.status==="signed-in"&&!!inviteAuth.verifiedAccount&&!!inviteAuth.activeSongbookId
            ?()=>window.dispatchEvent(new Event(OpenRehearsalManagerEvent)):undefined}
          onBassReview={currentSongId && score?.sections.length && (!AUTH_ENABLED || (inviteAuth.status === "signed-in" && inviteAuth.verifiedAccount && inviteAuth.activeSongbookId)) ? () => setBassReviewOpen(true) : undefined}
          onEditTrace={() => setEditTraceOpen(true)}
          onSendFeedback={() => setFeedbackOpen(true)}
          onApiKeys={() => setApiKeysOpen(true)}
        />
        <WriterHandoff ready={!AUTH_ENABLED || (inviteAuth.status === "signed-in" && !!inviteAuth.verifiedAccount)} />
      </div>

      <div className="flex flex-1 overflow-hidden print-full">
        {/* Left sidebar: AI + Properties drawers (collapsible) */}
        <div
          className={`shrink-0 print-hide transition-all duration-300 ease-in-out overflow-hidden ${
            leftPanelOpen ? "w-80" : "w-0"
          }`}
        >
          <div className="w-80 h-full flex flex-col bg-[#1a1a2e] text-gray-200 overflow-y-auto">
            {/* Sidebar header with close button */}
            <div className="flex items-center justify-between px-4 py-2 shrink-0">
              <span className="text-[10px] font-semibold uppercase tracking-widest text-gray-500">Panels</span>
              <button
                onClick={() => setLeftPanelOpen(false)}
                className="p-1 rounded hover:bg-white/10 text-gray-500 hover:text-gray-300 transition-colors"
                title="Close sidebar (Cmd+B)"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </button>
            </div>
            {/* Properties drawer */}
            <DrawerSection title="Properties" open={uiState.propsDrawerOpen} onToggle={(v) => setUIState({ propsDrawerOpen: v })}>
              <PropertiesPanel embedded />
            </DrawerSection>

            {/* AI Chat drawer */}
            <DrawerSection
              title="AI Assistant"
              open={uiState.aiDrawerOpen}
              onToggle={(v) => {
                logEvent({ event: v ? "ai_panel_open" : "ai_panel_close", scoreType: scoreTypeOf(score) });
                setUIState({ aiDrawerOpen: v });
              }}
              flex
            >
              <PromptPanel onOpenApiKeys={() => setApiKeysOpen(true)} />
            </DrawerSection>
          </div>
        </div>

        {/* Sidebar toggle */}
        {!leftPanelOpen && (
          <button
            onClick={() => setLeftPanelOpen(true)}
            className="print-hide shrink-0 w-7 flex items-center justify-center bg-[#1a1a2e] hover:bg-[#16213e] border-r border-gray-800 text-gray-500 hover:text-gray-300 transition-colors"
            title="Show sidebar (Cmd+B)"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {/* Center: Score View — chord chart if `sections` is populated, else notation */}
        <div className="flex-1 overflow-auto print-full bg-[#f8f9fa]">
          {score ? (
            score.sections && score.sections.length > 0 ? (
              // Edit and Perform must scroll the entire chart and annotation
              // layer together. A viewport-height wrapper around a separately
              // scrolling ChordChartView makes bubbles stay over the screen
              // while lyrics move underneath them.
              <div className="score-container min-h-full relative bg-[#0f0f1f]" data-edit-chart-content>
                <ChordChartView score={score} bassReviewHighlight={bassHighlight?.songId===currentSongId && bassHighlight.alignment===alignmentFingerprint(score) && bassHighlight.content===JSON.stringify(score.sections.find(s=>s.id===bassHighlight.sectionId)) && bassHighlight.scope===(AUTH_ENABLED ? JSON.stringify([inviteAuth.verifiedAccount?.sub,inviteAuth.activeSongbookId]) : "local") ? bassHighlight : null} onClearBassHighlight={()=>setBassHighlight(null)} onOpenBassReview={()=>setBassReviewOpen(true)} />
                <AnnotationLayer />
              </div>
            ) : (
              <div className="score-container h-full relative">
                <ScoreRenderer
                  score={score}
                  zoom={zoom}
                  layout={layout}
                  onReady={(h) => { printFnRef.current = h.printScore; }}
                  cursorPosition={cursorPosition}
                  selectedNote={selectedNote}
                  onScoreClick={handleScoreClick}
                  selection={selection}
                  playbackPosition={
                    playbackPos
                      ? {
                          measure: playbackPos.measure,
                          beat: playbackPos.beat,
                          // Show on first staff during playback — most users have
                          // a single staff anyway. A future improvement: track
                          // which staff/voice each scheduled event came from.
                          staffIndex: 0,
                        }
                      : null
                  }
                />
                <AnnotationLayer />
              </div>
            )
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-gray-400 space-y-4 print-hide">
              <div className="text-7xl opacity-20">&#119070;</div>
              <p className="text-lg font-light tracking-wide">No score yet</p>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => {
                    logEvent({ event: "score_new", name: "notation" });
                    resetStore();
                    setScore({
                      id: uuidv4(),
                      title: "Untitled Score",
                      composer: "",
                      tempo: 120,
                      timeSignature: "4/4",
                      keySignature: "C",
                      measures: 16,
                      anacrusis: false,
      measureChanges: [],
                      staves: [{
                        id: uuidv4(),
                        name: "Staff 1",
                        clef: "treble",
                        lyricsMode: "none",
                        voices: [{ id: uuidv4(), role: "general", notes: [] }],
                      }],
                      chordSymbols: [],
                      rehearsalMarks: [],
                      repeats: [],
                      sections: [],
                      form: [],
                      metadata: {},
                      annotations: [],
                    });
                  }}
                  className="px-4 py-2 text-sm rounded-md border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  New Score (Notation)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    logEvent({ event: "score_new", name: "chord-chart" });
                    resetStore();
                    setScore({
                      id: uuidv4(),
                      title: "Untitled Song",
                      composer: "",
                      tempo: 120,
                      timeSignature: "4/4",
                      keySignature: "C",
                      measures: 1,
                      anacrusis: false,
      measureChanges: [],
                      staves: [],
                      chordSymbols: [],
                      rehearsalMarks: [],
                      repeats: [],
                      sections: [{
                        id: "v1",
                        label: "Verse 1",
                        lines: [{ chords: "", lyrics: "" }],
                      }],
                      form: [],
                      metadata: {},
                      annotations: [],
                    });
                  }}
                  className="px-4 py-2 text-sm rounded-md border border-pink-400 bg-pink-50 text-pink-700 hover:bg-pink-100 transition-colors"
                >
                  New Chord Chart
                </button>
              </div>
              <p className="text-xs text-gray-500">
                Or describe a song in the AI panel on the left to generate one.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Annotation filter bar */}
      <AnnotationFilterBar />

      {/* Bottom status bar */}
      {score && (
        <div className="print-hide flex items-center justify-between px-4 py-1.5 bg-[#0f0f23] text-white text-xs font-mono border-t border-white/10">
          <div className="flex items-center gap-3">
            {/* Playback controls \u2014 Rewind | Play/Stop */}
            <button
              onClick={rewindToStart}
              className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-white/5 hover:bg-white/10 text-gray-300 transition-colors"
              title="Rewind to start"
              aria-label="Rewind"
            >
              \u23EE
            </button>
            <button
              onClick={togglePlayPause}
              className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors ${
                playing
                  ? "bg-red-600 hover:bg-red-700 text-white"
                  : "bg-green-600 hover:bg-green-700 text-white"
              }`}
              title={playing ? "Stop playback (Space)" : `Play (Space)${selection ? ` \u2014 m${selection.startMeasure}-${selection.endMeasure}` : ""}`}
            >
              {playing ? "\u25A0 Stop" : "\u25B6 Play"}
            </button>
            {/* Loop toggle: when on, playback re-fires when it ends.
                Combined with a measure selection this is an A-B loop. */}
            <button
              onClick={() => setLoopEnabled(v => !v)}
              className={`px-1.5 py-0.5 rounded text-[11px] font-bold transition-colors ${
                loopEnabled
                  ? "bg-amber-600 hover:bg-amber-700 text-white"
                  : "bg-white/5 hover:bg-white/10 text-gray-400"
              }`}
              title={loopEnabled
                ? `Loop ${selection ? "selection" : "song"} \u2014 click to disable`
                : "Loop playback (uses selection if any)"}
              aria-label="Toggle loop"
            >
              \u27F2
            </button>
            {playbackPos && (
              <span className="text-green-400 text-[10px]">
                M{playbackPos.measure}:B{playbackPos.beat.toFixed(1)}
              </span>
            )}

            {/* Metronome toggle — continuous click during playback. */}
            <button
              onClick={() => setPlaybackPrefs(p => ({ ...p, metronome: !p.metronome }))}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors ${
                playbackPrefs.metronome
                  ? "bg-amber-600 hover:bg-amber-700 text-white"
                  : "bg-white/5 hover:bg-white/10 text-gray-400"
              }`}
              title="Metronome click during playback"
              aria-label="Toggle metronome"
            >
              ♩
            </button>

            {/* Count-in cycle: 0 → 1 → 2 → 0 bars before playback. */}
            <button
              onClick={() => setPlaybackPrefs(p => ({ ...p, countInBars: ((p.countInBars + 1) % 3) as 0 | 1 | 2 }))}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors min-w-[28px] ${
                playbackPrefs.countInBars > 0
                  ? "bg-amber-600 hover:bg-amber-700 text-white"
                  : "bg-white/5 hover:bg-white/10 text-gray-400"
              }`}
              title={`Count-in: ${playbackPrefs.countInBars} bar${playbackPrefs.countInBars === 1 ? "" : "s"} before play`}
              aria-label="Cycle count-in bars"
            >
              {playbackPrefs.countInBars > 0 ? `+${playbackPrefs.countInBars}` : "+0"}
            </button>

            {/* Divider */}
            <span className="text-gray-600">|</span>

            {/* Cursor position (editable) */}
            {stepEntry && (
              <>
                {editingPosition ? (
                  <form
                    className="flex items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const m = parseInt(editMeasure);
                      const b = parseFloat(editBeat);
                      if (!isNaN(m) && !isNaN(b) && m >= 1 && b >= 1) {
                        const maxM = score?.measures || 999;
                        setStepEntry({ ...stepEntry, measure: Math.min(m, maxM), beat: Math.round(b * 1000) / 1000 });
                      }
                      setEditingPosition(false);
                    }}
                  >
                    <span className="text-blue-300 text-[10px]">Cursor:</span>
                    <span className="text-blue-300 text-[10px]">M</span>
                    <input
                      autoFocus
                      type="number"
                      min={1}
                      value={editMeasure}
                      onChange={(e) => setEditMeasure(e.target.value)}
                      className="w-10 px-1 py-0 text-[11px] bg-gray-700 text-blue-300 font-bold border border-gray-600 rounded text-center"
                      onKeyDown={(e) => { if (e.key === "Escape") setEditingPosition(false); }}
                    />
                    <span className="text-blue-300 text-[10px]">B</span>
                    <input
                      type="number"
                      min={1}
                      step={0.5}
                      value={editBeat}
                      onChange={(e) => setEditBeat(e.target.value)}
                      className="w-12 px-1 py-0 text-[11px] bg-gray-700 text-blue-300 font-bold border border-gray-600 rounded text-center"
                      onKeyDown={(e) => { if (e.key === "Escape") setEditingPosition(false); }}
                    />
                    <button type="submit" className="text-[10px] text-green-400 hover:text-green-300">Go</button>
                  </form>
                ) : (
                  <span
                    className="text-blue-300 font-bold cursor-pointer hover:text-blue-200 select-none"
                    onClick={() => {
                      setEditMeasure(String(stepEntry.measure));
                      setEditBeat(String(stepEntry.beat));
                      setEditingPosition(true);
                    }}
                    title="Click to edit cursor position"
                  >
                    Cursor M{stepEntry.measure}:B{stepEntry.beat % 1 === 0 ? stepEntry.beat : stepEntry.beat.toFixed(2)}
                  </span>
                )}
                <span className="text-gray-500 text-[10px]">
                  {score?.staves.find(s => s.id === stepEntry.staffId)?.name || ""}
                </span>
              </>
            )}

            {/* Selected note info */}
            {selectedNote && (
              <>
                <span className="text-gray-600">|</span>
                <span className="text-blue-300 text-[10px] font-medium">
                  {selectedNote.pitch} M{selectedNote.measure}:B{selectedNote.beat}
                  {(() => {
                    const staff = score?.staves[selectedNote.staffIndex];
                    const voice = staff?.voices[0];
                    const n = voice?.notes.find(
                      n => n.measure === selectedNote.measure && Math.abs(n.beat - selectedNote.beat) < 0.05 && n.pitch === selectedNote.pitch
                    );
                    if (!n) return "";
                    return ` ${n.duration}${n.dots ? "." : ""}${n.tieStart ? " tie" : ""}${n.lyric ? ` "${n.lyric}"` : ""}`;
                  })()}
                </span>
              </>
            )}

            <span className="text-gray-600">|</span>

            {/* Selection range with staff toggles */}
            {selection ? (
              <div className="flex items-center gap-1.5">
                <span className="text-blue-300 text-[10px] font-medium">
                  m{selection.startMeasure}
                  {selection.endMeasure !== selection.startMeasure ? `-${selection.endMeasure}` : ""}
                  {selection.startBeat ? `:b${selection.startBeat}` : ""}
                  {selection.endBeat && selection.endBeat !== selection.startBeat ? `-b${selection.endBeat}` : ""}
                </span>
                {score.staves.length > 1 && (
                  <div className="flex items-center gap-px">
                    {score.staves.map((staff) => {
                      const active = !selection.staffIds || selection.staffIds.includes(staff.id);
                      return (
                        <button
                          key={staff.id}
                          onClick={() => {
                            const allIds = score.staves.map(s => s.id);
                            const current = selection.staffIds || allIds;
                            const updated = active
                              ? current.filter(id => id !== staff.id)
                              : [...current, staff.id];
                            if (updated.length === 0) return;
                            setSelection({
                              ...selection,
                              staffIds: updated.length === allIds.length ? undefined : updated,
                            });
                          }}
                          className={`px-1 py-0 text-[9px] rounded transition-colors ${
                            active
                              ? "bg-blue-600 text-white"
                              : "bg-gray-700 text-gray-500"
                          }`}
                          title={`${active ? "Exclude" : "Include"} ${staff.name}`}
                        >
                          {staff.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  onClick={() => setSelection(null)}
                  className="px-1 py-0 text-[9px] text-gray-400 hover:text-white transition-colors"
                  title="Clear selection (Escape)"
                >
                  Clear
                </button>
              </div>
            ) : (
              <span className="text-gray-500 text-[10px]">No selection</span>
            )}

            {/* Divider */}
            <span className="text-gray-600">|</span>

            {/* Copy/Paste controls */}
            <button
              onClick={() => {
                const msg = copySelection();
                if (msg) addMessage({ id: crypto.randomUUID(), role: "assistant", content: msg, timestamp: Date.now() });
              }}
              disabled={!selection}
              className="px-1.5 py-0.5 text-[10px] rounded bg-gray-700 hover:bg-gray-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Copy selected measures (Cmd+C)"
            >
              Copy
            </button>
            <button
              onClick={() => {
                const msg = pasteAtSelection();
                if (msg) addMessage({ id: crypto.randomUUID(), role: "assistant", content: msg, timestamp: Date.now() });
              }}
              disabled={!clipboard || !selection}
              className="px-1.5 py-0.5 text-[10px] rounded bg-gray-700 hover:bg-gray-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Paste at selection (Cmd+V)"
            >
              Paste
            </button>
            {clipboard && (
              <span className="text-gray-500 text-[10px]">
                Clip: {clipboard.measureCount}m, {clipboard.staves.reduce((s, st) => s + st.voices.reduce((v, vo) => v + vo.notes.length, 0), 0)} notes
              </span>
            )}

            <span className="text-gray-600">|</span>

            {/* MIDI keyboard */}
            <MidiKeyboard />

            <span className="text-gray-600">|</span>

            {/* Lyric entry */}
            <button
              onClick={() => {
                if (lyricMode) {
                  setLyricMode(false);
                  setLyricHighlight(null);
                } else if (stepEntry) {
                  // Ensure lyricsMode is "attached" on the staff
                  applyPatches([{
                    op: "update_staff" as const,
                    staffId: stepEntry.staffId,
                    lyricsMode: "attached" as const,
                  }]);
                  setLyricMode(true);
                }
              }}
              disabled={!stepEntry}
              className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                lyricMode
                  ? "bg-pink-600 text-white hover:bg-pink-700"
                  : "bg-gray-700 hover:bg-gray-600 disabled:opacity-30 disabled:cursor-not-allowed"
              }`}
              title="Enter lyric mode: type words under notes (click a note first)"
            >
              Lyric
            </button>
          </div>

          <div className="flex items-center gap-2 text-gray-500 text-[10px]">
            <span>{score?.timeSignature || "4/4"}</span>
            <span>{score?.tempo || 120}bpm</span>
            <span>{score?.measures}m</span>
          </div>
        </div>
      )}

      {/* Lyric entry bar */}
      {lyricMode && stepEntry && score && (
        <LyricEntryBar
          staffId={stepEntry.staffId}
          voiceId={stepEntry.voiceId}
          startMeasure={stepEntry.measure}
          startBeat={stepEntry.beat}
          jumpKey={lyricJumpKey}
          onClose={() => { setLyricMode(false); setLyricHighlight(null); setSelectedNote(null); }}
          onCurrentNote={(info) => {
            setLyricHighlight(info);
            if (info) {
              const staff = score.staves[info.staffIndex];
              const voice = staff?.voices.find(v => v.id === stepEntry.voiceId) || staff?.voices[0];
              const note = voice?.notes.find(n => n.measure === info.measure && Math.abs(n.beat - info.beat) < 0.01 && n.pitch !== "rest");
              setSelectedNote({ measure: info.measure, beat: info.beat, staffIndex: info.staffIndex, pitch: note?.pitch || "" });
              // Move cursor to follow the lyric navigation
              setStepEntry({ ...stepEntry, measure: info.measure, beat: info.beat, staffId: staff.id });
            } else {
              setSelectedNote(null);
            }
          }}
        />
      )}

      {/* Right-click context menu */}
      {contextMenu && (
        <NoteContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          note={contextMenu.note}
          onClose={() => setContextMenu(null)}
          onLyricEdit={() => {
            if (!stepEntry) return;
            applyPatches([{
              op: "update_staff" as const,
              staffId: stepEntry.staffId,
              lyricsMode: "attached" as const,
            }]);
            setLyricMode(true);
          }}
          onAIEdit={(n, pos) => setInlineAI({ note: n, position: pos })}
        />
      )}

      {/* Inline AI prompt (from right-click → Edit with AI) */}
      {inlineAI && (
        <InlineAIPrompt
          note={inlineAI.note}
          position={inlineAI.position}
          onClose={() => setInlineAI(null)}
        />
      )}

      {/* Command palette */}
      <CommandPalette
        commands={paletteCommands}
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
      />

      {/* Riff peek card. Gated on edit mode: the editor's chart stays mounted
          beneath the perform overlay, and PerformView mounts its own host, so
          an ungated one here would stack a second card on the first. */}
      {!uiState.performMode && <RiffPeekHost />}
      {!uiState.performMode && <RiffEditorHost />}

      {/* Paste Lyrics / Chords modal */}
      {pasteLyricsOpen && (
        <PasteLyricsModal onClose={() => setPasteLyricsOpen(false)} />
      )}

      {/* My Songs modal */}
      {songLibrary && (
        <MySongsModal key={songLibrary} initialTab={songLibrary} onClose={() => setSongLibrary(null)} />
      )}

      {/* API Keys (BYOK) modal */}
      {apiKeysOpen && (
        <ApiKeyModal onClose={() => setApiKeysOpen(false)} />
      )}

      {/* Autosave recovery dialog */}
      {autosaveDialogOpen && (
        <AutosaveRecoveryDialog onClose={() => setAutosaveDialogOpen(false)} />
      )}

      {/* Songbook JSON import — hidden file input + preview/choice modal */}
      <input
        ref={songbookInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleSongbookFileSelected}
      />
      {importPayload && (
        <ImportSongbookDialog
          payload={importPayload}
          currentDeviceId={CLOUD_ENABLED ? getDeviceId() : ""}
          currentLocalCount={getSongs().length}
          onCancel={() => setImportPayload(null)}
          onFork={() => doImportSongs("fork", importPayload.songs)}
          onReplace={() => doImportSongs("replace", importPayload.songs)}
        />
      )}

      {/* Join shared songbook prompt (from ?join=<deviceId> link) */}
      {joinCode && (
        <JoinSongbookModal
          code={joinCode}
          onCancel={() => {
            stripJoinParam();
            setJoinCode(null);
          }}
          onJoined={() => {
            stripJoinParam();
            setJoinCode(null);
          }}
        />
      )}

      {score?.sections.length && currentSongId && (!AUTH_ENABLED || (inviteAuth.status === "signed-in" && inviteAuth.verifiedAccount && inviteAuth.activeSongbookId)) ? (
        <BassPartReview key={AUTH_ENABLED ? JSON.stringify([inviteAuth.verifiedAccount!.sub, inviteAuth.activeSongbookId]) : "local"} score={score} songId={currentSongId} scope={AUTH_ENABLED ? JSON.stringify([inviteAuth.verifiedAccount!.sub, inviteAuth.activeSongbookId]) : "local"} open={bassReviewOpen} onOpenChange={setBassReviewOpen} onJump={(sectionId,message)=>{
          setBassHighlight({songId:currentSongId,sectionId,message,alignment:alignmentFingerprint(score),content:JSON.stringify(score.sections.find(s=>s.id===sectionId)),scope:AUTH_ENABLED ? JSON.stringify([inviteAuth.verifiedAccount!.sub,inviteAuth.activeSongbookId]) : "local"});
          requestAnimationFrame(()=>{Array.from(document.querySelectorAll<HTMLElement>("[data-bass-review-section]")).find(el=>el.dataset.bassReviewSection===sectionId)?.scrollIntoView({behavior:"smooth",block:"center"});});
        }} />
      ) : null}
      {/* Perform view — full-screen overlay, chord-chart only */}
      {uiState.performMode && score?.sections && score.sections.length > 0 && (
        <PerformView
          key={rehearsalDestination?.nonce??0}
          score={score}
          onExit={() => {setRehearsalDestination(undefined);setUIState({ performMode: false, annotationMode: false });}}
          rehearsalDestination={rehearsalDestination}
          rehearsalBookId={inviteAuth.activeSongbookId??undefined}
          onOpenMySongs={() => setSongLibrary("songs")}
          onOpenSets={() => setSongLibrary("sets")}
          onMarkRehearsalSpot={rehearsalMarker}
          rehearsalControls={rehearsalControls}
        />
      )}

      {/* Concurrent-edit conflict modal (#87). Opened when cloudAutosave's
          409 path fires; the three resolution paths each clear `conflict`. */}
      {conflict && conflict.local && (
        <ConflictModal
          current={conflict.current}
          local={conflict.local}
          songId={conflict.songId}
          onKeepMine={async () => {
            // Force last-write-wins: re-save with no expectedVersion so the
            // server skips the concurrency check.
            try {
              const dto = await cloudPutSong({
                id: conflict.songId,
                title: conflict.current.title,
                score: conflict.local!,
                folder: conflict.current.folder ?? null,
              });
              updateSong(conflict.songId, {
                score: conflict.local!,
                cloudVersion: dto.version,
                savedAt: dto.savedAt,
                pendingSync: false,
              });
            } catch (err) {
              // Don't swallow: the song still has unpushed edits. Keep it
              // marked dirty (so sync won't tombstone it) and queue a retry
              // so the work reaches cloud — and the other device — later.
              console.warn("[conflict] keep-mine save failed", err);
              updateSong(conflict.songId, { pendingSync: true });
              enqueueOffline({
                type: "put",
                id: conflict.songId,
                title: conflict.current.title,
                score: conflict.local!,
                savedAt: Date.now(),
              });
            }
            setConflict(null);
          }}
          onDiscardMine={() => {
            // Adopt the cloud version: replace open score (if that song is
            // still the open one), advance local entry's cloudVersion so
            // future saves go through cleanly.
            adoptMergedScore(conflict.songId, conflict.current.score);
            updateSong(conflict.songId, {
              score: conflict.current.score,
              cloudVersion: conflict.current.version,
              savedAt: conflict.current.savedAt,
              pendingSync: false,
            });
            setConflict(null);
          }}
          onCancel={() => setConflict(null)}
        />
      )}

      {/* Mode cluster — pinned top-right in the SAME screen position used
          in PerformView. In edit mode the neighbor of Annotate is Perform;
          in perform mode it's Edit (rendered by PerformView). The Perform
          button is disabled unless the score has chord-chart sections. */}
      {!uiState.performMode && score && (
        <div className="fixed top-3 right-3 z-40 flex items-center gap-1 rounded-xl bg-gray-900/80 backdrop-blur-sm shadow border border-white/10 p-1 print-hide">
          <AnnotateToggle />
          <button
            type="button"
            onClick={() => {
              if (!(score.sections && score.sections.length > 0)) return;
              setUIState({ performMode: true });
            }}
            disabled={!(score.sections && score.sections.length > 0)}
            className="px-3 h-11 rounded-lg bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-blue-600"
            title={(score.sections && score.sections.length > 0) ? "Open the perform view" : "Perform mode requires a chord-chart score"}
            aria-label="Perform"
          >
            Perform
          </button>
        </div>
      )}

      {/* Floating feedback button — visible in all modes, above status bar. */}
      <button
        type="button"
        onClick={() => setFeedbackOpen(true)}
        title="Send feedback"
        aria-label="Send feedback"
        className="print-hide fixed bottom-12 right-4 z-40 w-10 h-10 rounded-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white shadow-lg flex items-center justify-center text-lg font-semibold transition-colors"
      >
        ?
      </button>

      {/* Feedback modal */}
      {feedbackOpen && (
        <FeedbackModal onClose={() => setFeedbackOpen(false)} />
      )}

      {/* Analytics debug overlay (?debug=1 / Ctrl+Shift+D) */}
      {editTraceRecording && (
        <button type="button" className="print-hide fixed bottom-3 left-3 z-50 min-h-11 rounded-lg bg-[#1a1a2e] px-3 text-xs font-medium text-white shadow focus-visible:ring-2 focus-visible:ring-blue-500"
          onClick={() => setEditTraceOpen(true)}>Recording edit trace</button>
      )}
      {editTraceOpen && <EditTraceDialog onClose={() => setEditTraceOpen(false)} />}
      <RehearsalRecorder performMode={uiState.performMode} onMarkerReady={onRehearsalMarkerReady} onControlsReady={setRehearsalControls} />
      <DebugOverlay />
    </div>
  );
}

/** Collapsible drawer section for the sidebar.
 * `flex` mode: when open, fills remaining vertical space (for the chat panel).
 * Supports controlled (`open`/`onToggle`) or uncontrolled (`defaultOpen`) modes. */
function DrawerSection({ title, open: controlledOpen, onToggle, defaultOpen = false, flex = false, children }: {
  title: string;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  defaultOpen?: boolean;
  flex?: boolean;
  children: React.ReactNode;
}) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen !== undefined ? controlledOpen : localOpen;
  const toggle = () => {
    const next = !isOpen;
    if (onToggle) onToggle(next);
    else setLocalOpen(next);
  };
  return (
    <div className={`border-t border-gray-700/50 ${flex && isOpen ? "flex-1 min-h-0 flex flex-col" : ""}`}>
      <button
        onClick={toggle}
        className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-gray-400 hover:text-gray-200 hover:bg-white/5 transition-colors shrink-0"
      >
        <span>{title}</span>
        <svg
          className={`w-3 h-3 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {flex ? (
        <div className={`transition-all duration-200 ease-in-out overflow-hidden ${isOpen ? "flex-1 min-h-0 flex flex-col" : "h-0"}`}>
          {children}
        </div>
      ) : (
        <div className={`transition-all duration-200 ease-in-out overflow-hidden ${isOpen ? "max-h-[5000px] opacity-100" : "max-h-0 opacity-0"}`}>
          <div className="overflow-y-auto" style={{ maxHeight: "calc(100vh - 10rem)" }}>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
