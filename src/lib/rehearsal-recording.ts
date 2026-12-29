// Rehearsal media stays in IndexedDB until explicitly exported or backed
// up to private S3. IndexedDB can be evicted; it is not an archival store.
import type {PlannedRehearsal} from "./rehearsal-plan";
import type {CaptureHealth} from "./rehearsal-capture-health";
import type {RehearsalPeaks} from "./rehearsal-peaks";
import type {SharedWaveform} from "./shared-rehearsal-report";

export type RehearsalProcessing=
  |{status:"queued"|"failed"}
  |{status:"ready";bytes:number;balance:"centered"|"stereo"|"silent";waveform:SharedWaveform;activityMs:number;partial:boolean};

export type RehearsalState = "recording" | "complete" | "interrupted";
export interface RehearsalSession {
  id: string;
  owner: string;
  rehearsalId?: string;
  plannedSet?: PlannedRehearsal;
  reportSynced?: boolean;
  /** Present only on a take loaded from the owner catalog. */
  syncedEventsBytes?: number;
  localAudioRemoved?: boolean;
  waveformPeaks?: RehearsalPeaks;
  captureHealth?: CaptureHealth;
  startedAt: number;
  endedAt?: number;
  mimeType: string;
  bitrate: number;
  state: RehearsalState;
  bytes: number;
  chunks: number;
  cloud?: "pending" | "saved";
  autoBackup: boolean;
  /** Explicit consent for this new recorder take. Absent on legacy files and all listening copies. */
  automaticReport?: true;
  /** Server projection only, never part of an original's activity archive. */
  processing?: RehearsalProcessing;
  error?: string;
}
export interface RehearsalEvent {
  sessionId: string;
  seq: number;
  elapsedMs: number;
  wallTime: number;
  kind: "chart" | "scroll" | "visibility" | "marker" | "stop" | "outside-chart" | "back-in-charts";
  chartId?: string;
  title?: string;
  bookId?: string;
  sectionId?: string;
  sectionLabel?: string;
  position?: number;
  hidden?: boolean;
}
export type RehearsalMarker = (section?: Pick<RehearsalEvent,"sectionId"|"sectionLabel">) => Promise<boolean>;
export type RehearsalPerformControls = {
  phase: "recording"|"paused"|"stopping"|"saved";
  togglePause:()=>void;
  outsideChart:boolean;
  toggleOutsideChart:()=>void;
  stop:()=>void;
  newTake:()=>void;
};
interface AudioChunk { sessionId: string; index: number; blob: Blob | ArrayBuffer }

export const MAX_REHEARSAL_BYTES = 512 * 1024 * 1024;
const DB = "charts-rehearsal-v1";
let dbPromise: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("sessions", {keyPath:"id"}).createIndex("owner","owner");
        db.createObjectStore("chunks", {keyPath:["sessionId","index"]});
        db.createObjectStore("events", {keyPath:["sessionId","seq"]});
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {db.close(); dbPromise=undefined;};
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error("Rehearsal storage unavailable"));
      req.onblocked = () => reject(new Error("Close other Charts tabs and retry."));
    }).catch(error => {dbPromise=undefined; throw error;});
  }
  return dbPromise;
}
function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve,reject) => {
    tx.oncomplete=()=>resolve();
    tx.onabort=tx.onerror=()=>reject(tx.error ?? new Error("Local recording storage failed"));
  });
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error ?? new Error("Local recording read failed"));
  });
}
export async function putSession(session: RehearsalSession): Promise<void> {
  const db=await database();
  const tx=db.transaction("sessions","readwrite"), done=completed(tx);
  tx.objectStore("sessions").put(session);
  await done;
}
export async function appendChunk(session: RehearsalSession, index: number, blob: Blob): Promise<void> {
  // Safari can fail to persist Blob-backed files in IndexedDB. Persist the
  // bytes of each small chunk; still read legacy Blob chunks from old takes.
  const bytes=await blob.arrayBuffer(), db=await database();
  const tx=db.transaction(["sessions","chunks"],"readwrite"), done=completed(tx);
  tx.objectStore("chunks").add({sessionId:session.id,index,blob:bytes} satisfies AudioChunk);
  tx.objectStore("sessions").put(session);
  await done;
}
export async function appendEvent(event: RehearsalEvent): Promise<void> {
  const db=await database(), tx=db.transaction("events","readwrite"), done=completed(tx);
  tx.objectStore("events").put(event);
  await done;
}
export async function listRehearsals(owner: string): Promise<RehearsalSession[]> {
  const db=await database();
  const rows=await result(db.transaction("sessions").objectStore("sessions").index("owner").getAll(owner)) as RehearsalSession[];
  return rows.sort((a,b)=>b.startedAt-a.startedAt);
}
function sessionRange(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
}
async function requireSession(owner:string,id:string): Promise<RehearsalSession> {
  const db=await database();
  const session=await result(db.transaction("sessions").objectStore("sessions").get(id)) as RehearsalSession|undefined;
  if (!session || session.owner!==owner) throw new Error("Recording is not available for this account.");
  return session;
}
export async function readAudio(owner:string,id:string): Promise<Blob> {
  const session=await requireSession(owner,id), db=await database();
  const chunks=await result(db.transaction("chunks").objectStore("chunks").getAll(sessionRange(id))) as AudioChunk[];
  if (!chunks.length) throw new Error("No audio chunks were saved.");
  // MediaRecorder fragments from one recording are concatenated in sequence.
  // An interrupted container may need repair. This is not a transcode.
  return new Blob(chunks.map(c=>c.blob),{type:session.mimeType});
}
export async function readEventLog(owner:string,id:string): Promise<Blob> {
  const session=await requireSession(owner,id), db=await database();
  const events=await result(db.transaction("events").objectStore("events").getAll(sessionRange(id))) as RehearsalEvent[];
  // Stable backup manifest: cloud state and account ID do not travel with it.
  const {owner:_owner,cloud:_cloud,processing:_processing,reportSynced:_synced,...metadata}=session;
  void _owner; void _cloud; void _processing; void _synced;
  return new Blob([JSON.stringify({format:"charts-rehearsal-v1",session:metadata,events},null,2)],{type:"application/json"});
}
/** Free device audio without deleting the take, its activity, or its cloud object. */
export async function discardBackedUpAudio(owner:string,id:string):Promise<void> {
  const session=await requireSession(owner,id);
  if(session.cloud!=="saved"||session.state==="recording"||session.localAudioRemoved)
    throw new Error("Only a completed verified backup can be removed from this device.");
  const db=await database();
  const tx=db.transaction(["sessions","chunks"],"readwrite"),done=completed(tx);
  tx.objectStore("sessions").put({...session,chunks:0,localAudioRemoved:true});
  tx.objectStore("chunks").delete(sessionRange(id));
  await done;
}
export async function deleteLocalRehearsal(owner:string,id:string): Promise<void> {
  await requireSession(owner,id);
  const db=await database();
  const tx=db.transaction(["sessions","chunks","events"],"readwrite"), done=completed(tx);
  tx.objectStore("sessions").delete(id);
  tx.objectStore("chunks").delete(sessionRange(id));
  tx.objectStore("events").delete(sessionRange(id));
  await done;
}
export function chooseRecordingMime(supported:(mime:string)=>boolean): string|undefined {
  return ["audio/mp4;codecs=mp4a.40.2","audio/mp4","audio/webm;codecs=opus","audio/webm","audio/ogg;codecs=opus"].find(supported);
}
export function recordingExtension(mime:string): string {
  if (mime.includes("mp4") || mime.includes("aac")) return "m4a";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  return "audio";
}
export function elapsedLabel(ms:number):string {
  const s=Math.max(0,Math.floor(ms/1000));
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n=>String(n).padStart(2,"0")).join(":");
}
