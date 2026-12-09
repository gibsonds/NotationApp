"use client";
import { AUTH_ENABLED, COOKIE_SESSIONS, browserRequestHeaders, getAccessToken, getSnapshot } from "@/lib/auth";
import { readAudio, readEventLog, putSession, type RehearsalSession } from "@/lib/rehearsal-recording";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";
export const REHEARSAL_CLOUD_ENABLED = AUTH_ENABLED && !!API_BASE;
function assertOwner(owner: string) {
  const auth = getSnapshot();
  if (auth.status !== "signed-in" || !auth.verifiedAccount || owner !== "account:" + auth.verifiedAccount.sub)
    throw new Error("Sign in to the account that owns this rehearsal before backing it up.");
}
type UploadGrant = { saved: true } | { saved: false; url: string; headers: Record<string,string> };
async function grant(session: RehearsalSession, kind: "audio"|"events", blob: Blob, verifyOnly = false): Promise<UploadGrant> {
  assertOwner(session.owner);
  const token = await getAccessToken();
  assertOwner(session.owner);
  if (!token) throw new Error("Sign in to back up this rehearsal.");
  const response = await fetch(API_BASE + "/rehearsals/" + encodeURIComponent(session.id) + "/backup", {
    method:"POST", cache:"no-store",
    headers: {"content-type":"application/json", ...(COOKIE_SESSIONS ? browserRequestHeaders() : {authorization:"Bearer " + token})},
    body:JSON.stringify({kind,bytes:blob.size,mimeType:blob.type,verifyOnly}),
    signal:AbortSignal.timeout(20000),
  });
  assertOwner(session.owner);
  if (!response.ok) throw new Error(response.status === 404 || response.status === 503
    ? "Cloud recording backup is not enabled yet. Your local audio is retained."
    : "Cloud backup unavailable (" + response.status + "). Local audio is retained.");
  return response.json();
}
async function upload(session:RehearsalSession,kind:"audio"|"events",blob:Blob) {
  const g=await grant(session,kind,blob);
  if (g.saved) return;
  // Only the server-selected private S3 destination, with a short-lived,
  // size-bounded, conditional PUT. Never forward auth cookies to S3.
  const url = new URL(g.url);
  if (url.protocol !== "https:" || !/^notation-charts-rehearsals-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname))
    throw new Error("Unexpected rehearsal backup destination.");
  assertOwner(session.owner);
  const res=await fetch(url, {method:"PUT", body:blob, headers:g.headers, credentials:"omit",
    cache:"no-store", redirect:"error", signal:AbortSignal.timeout(20*60*1000)});
  if (!res.ok && res.status!==412) throw new Error("S3 upload failed (" + res.status + "). Local audio is retained.");
  const checked=await grant(session,kind,blob,true);
  if (!checked.saved) throw new Error("Cloud backup could not be verified. Local audio is retained.");
}
export async function backupRehearsal(session:RehearsalSession, mode: "auto" | "manual" = "auto"):Promise<void> {
  if(!REHEARSAL_CLOUD_ENABLED || (mode==="auto" && !session.autoBackup) || session.state==="recording" || session.cloud==="saved" || !session.bytes) return;
  assertOwner(session.owner);
  await upload(session,"audio",await readAudio(session.owner,session.id));
  await upload(session,"events",await readEventLog(session.owner,session.id));
  assertOwner(session.owner);
  await putSession({...session,cloud:"saved"});
}
